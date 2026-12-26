import { JobWithCompany } from '../../types';
import { getJobStatus } from '../jobStatus';

const COUNTRY_DEFAULT_CURRENCY: Record<string, string> = {
  usa: 'USD',
  us: 'USD',
  'united states': 'USD',
  india: 'INR',
  in: 'INR',
  uk: 'GBP',
  'united kingdom': 'GBP',
  gb: 'GBP',
  canada: 'CAD',
  ca: 'CAD',
  australia: 'AUD',
  au: 'AUD',
  germany: 'EUR',
  france: 'EUR',
  netherlands: 'EUR',
  spain: 'EUR',
  italy: 'EUR',
  ireland: 'EUR',
  singapore: 'SGD',
  uae: 'AED',
};

function mapEmploymentType(job: JobWithCompany): string {
  if (job.experience_level === 'Internship') return 'INTERN';
  switch (job.job_type) {
    case 'Contract':
    case 'Freelance':
      return 'CONTRACTOR';
    case 'On-site':
    case 'Remote':
    case 'Hybrid':
    default:
      return 'FULL_TIME';
  }
}

/**
 * Parse numeric salary values (e.g. "$120,000 - $150,000/yr", "₹12 - 18 LPA", "$65/hr")
 * into Schema.org MonetaryAmount. Returns undefined for non-numeric strings like "Competitive".
 */
function parseBaseSalary(
  salaryRange: string | null | undefined,
  locationCountry: string | null | undefined
): Record<string, unknown> | undefined {
  if (!salaryRange) return undefined;
  const raw = salaryRange.trim();
  if (!raw || !/\d/.test(raw)) return undefined;

  let currency = 'USD';
  if (/₹|\binr\b|\brs\.?\b|\blpa\b/i.test(raw)) currency = 'INR';
  else if (/€|\beur\b/i.test(raw)) currency = 'EUR';
  else if (/£|\bgbp\b/i.test(raw)) currency = 'GBP';
  else if (/\$|\busd\b/i.test(raw)) currency = 'USD';
  else if (locationCountry) {
    const mapped = COUNTRY_DEFAULT_CURRENCY[locationCountry.trim().toLowerCase()];
    if (mapped) currency = mapped;
  }

  let unitText: 'HOUR' | 'DAY' | 'WEEK' | 'MONTH' | 'YEAR' = 'YEAR';
  if (/\/\s*hr\b|\bper\s*hour\b|\bhourly\b/i.test(raw)) unitText = 'HOUR';
  else if (/\/\s*day\b|\bper\s*day\b|\bdaily\b/i.test(raw)) unitText = 'DAY';
  else if (/\/\s*wk\b|\bper\s*week\b|\bweekly\b/i.test(raw)) unitText = 'WEEK';
  else if (/\/\s*mo\b|\bper\s*month\b|\bmonthly\b/i.test(raw)) unitText = 'MONTH';

  const isLpa = /\blpa\b|\blakh\b|\blac\b/i.test(raw);
  const matches = [...raw.matchAll(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*(k|m|lpa|lakh|lac)?/gi)];
  const values = matches
    .map((m) => {
      let num = Number(m[1].replace(/,/g, ''));
      if (!Number.isFinite(num) || num <= 0) return null;
      const suffix = (m[2] || '').toLowerCase();
      if (suffix === 'k') num *= 1000;
      else if (suffix === 'm') num *= 1_000_000;
      else if (suffix === 'lpa' || suffix === 'lakh' || suffix === 'lac' || isLpa) num *= 100_000;
      return Math.round(num);
    })
    .filter((v): v is number => v !== null && v > 0);

  if (values.length === 0) return undefined;

  const quantitativeValue: Record<string, unknown> = {
    '@type': 'QuantitativeValue',
    unitText,
  };

  if (values.length >= 2) {
    const min = Math.min(values[0], values[1]);
    const max = Math.max(values[0], values[1]);
    quantitativeValue.minValue = min;
    if (max > min) quantitativeValue.maxValue = max;
  } else {
    quantitativeValue.value = values[0];
  }

  return {
    '@type': 'MonetaryAmount',
    currency,
    value: quantitativeValue,
  };
}

/**
 * Extract structured PostalAddress parts from location_city strings such as
 * "San Francisco, CA 94105", "Austin, TX", or "Bengaluru, Karnataka".
 */
function buildPostalAddress(
  locationCity: string | null | undefined,
  locationCountry: string | null | undefined
): Record<string, string> {
  const address: Record<string, string> = {
    '@type': 'PostalAddress',
  };

  const cityRaw = (locationCity || '').trim();
  const countryRaw = (locationCountry || '').trim();

  if (cityRaw && !/^remote$/i.test(cityRaw)) {
    const parts = cityRaw.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      address.addressLocality = parts[0];
      const regionPart = parts[1];
      const zipMatch = regionPart.match(/\b(\d{5,6}(?:-\d{4})?|[A-Z]\d[A-Z]\s?\d[A-Z]\d)\b/i);
      if (zipMatch) {
        address.postalCode = zipMatch[1].toUpperCase();
        const cleanedRegion = regionPart.replace(zipMatch[0], '').trim();
        if (cleanedRegion) address.addressRegion = cleanedRegion;
      } else {
        address.addressRegion = regionPart;
      }
      if (parts.length >= 3 && !address.postalCode) {
        const thirdZip = parts[2].match(/\b(\d{5,6}(?:-\d{4})?)\b/);
        if (thirdZip) address.postalCode = thirdZip[1];
      }
    } else {
      const zipMatch = cityRaw.match(/\b(\d{5,6}(?:-\d{4})?)\b/);
      if (zipMatch) {
        address.postalCode = zipMatch[1];
        const cleanedCity = cityRaw.replace(zipMatch[0], '').trim();
        if (cleanedCity) address.addressLocality = cleanedCity;
      } else {
        address.addressLocality = cityRaw;
      }
    }
  }

  if (countryRaw) {
    address.addressCountry = countryRaw;
  }

  return address;
}

export function buildJobPostingJsonLd(
  job: JobWithCompany,
  fallbackAboutText: string
): Record<string, unknown> {
  const descriptionSections = [
    job.description,
    job.responsibilities ? `<h3>Key Responsibilities</h3>${job.responsibilities}` : null,
    job.requirements ? `<h3>Requirements</h3>${job.requirements}` : null,
    job.benefits ? `<h3>Benefits &amp; Perks</h3>${job.benefits}` : null,
  ].filter((part): part is string => Boolean(part && part.trim()));

  const description =
    descriptionSections.length > 0 ? descriptionSections.join('\n') : fallbackAboutText;

  const { expiryDate } = getJobStatus(job.created_at);

  const hiringOrganization: Record<string, unknown> = {
    '@type': 'Organization',
    name: job.company.name,
  };
  if (job.company.website_url) hiringOrganization.sameAs = job.company.website_url;
  if (job.company.logo_url) hiringOrganization.logo = job.company.logo_url;

  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org/',
    '@type': 'JobPosting',
    title: job.title,
    description,
    identifier: {
      '@type': 'PropertyValue',
      name: job.company.name,
      value: job.id,
    },
    datePosted: job.created_at,
    employmentType: mapEmploymentType(job),
    hiringOrganization,
  };

  if (expiryDate && !Number.isNaN(expiryDate.getTime())) {
    schema.validThrough = expiryDate.toISOString();
  }

  const postalAddress = buildPostalAddress(job.location_city, job.location_country);
  if (postalAddress.addressLocality || postalAddress.addressCountry) {
    schema.jobLocation = {
      '@type': 'Place',
      address: postalAddress,
    };
  }

  if (job.job_type === 'Remote') {
    schema.jobLocationType = 'TELECOMMUTE';
    if (job.location_country) {
      schema.applicantLocationRequirements = {
        '@type': 'Country',
        name: job.location_country,
      };
    }
  }

  const baseSalary = parseBaseSalary(job.salary_range, job.location_country);
  if (baseSalary) {
    schema.baseSalary = baseSalary;
  }

  return schema;
}
