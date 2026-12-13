// IANA zones as a person picks them: "New York" with its region and its short names across the
// year ("EST/EDT"), searchable by city, region, id or abbreviation. Intl owns the data; nothing here
// hard-codes a zone, so a runtime with newer tz data lists its zones as they are.

export type TimeZoneOption = {
  zone: string
  /** The zone's last segment, read as a place: "New York", "Ho Chi Minh". */
  city: string
  /** What comes before it: "America", "America/Argentina"; empty for UTC-style ids. */
  region: string
  /** Its short names in January and July, deduplicated: "EST/EDT", "GMT+1/GMT+2", "UTC". */
  abbreviations: string
}

/** Every zone this runtime knows, plus the ones the caller must be able to show (its own, a saved one). */
export function knownTimeZones(extra: readonly string[] = []): string[] {
  let zones: string[] = []
  try {
    zones = Intl.supportedValuesOf('timeZone')
  } catch {
    zones = []
  }
  const all = new Set(zones)
  for (const zone of ['UTC', ...extra]) {
    if (zone) {
      all.add(zone)
    }
  }
  return [...all]
}

function shortName(zone: string, locale: string, at: number): string {
  try {
    const part = new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: 'short' })
      .formatToParts(new Date(at))
      .find((entry) => entry.type === 'timeZoneName')
    return part?.value ?? ''
  } catch {
    return ''
  }
}

/** One zone's label; `year` picks the January and July instants its two short names come from. */
export function timeZoneOption(zone: string, locale: string, year: number): TimeZoneOption {
  const segments = zone.split('/')
  const city = (segments.at(-1) ?? zone).replaceAll('_', ' ')
  const region = segments.slice(0, -1).join('/').replaceAll('_', ' ')
  const winter = shortName(zone, locale, Date.UTC(year, 0, 15))
  const summer = shortName(zone, locale, Date.UTC(year, 6, 15))
  const abbreviations =
    winter === summer || !summer ? winter : winter ? `${winter}/${summer}` : summer
  return { zone, city, region, abbreviations }
}

/** "New York (EST/EDT)": how a zone reads on a row or a trigger. */
export function timeZoneLabel(option: TimeZoneOption): string {
  return option.abbreviations && option.abbreviations !== option.city
    ? `${option.city} (${option.abbreviations})`
    : option.city
}

/** Every term of the query must appear in the zone's id, city, region or abbreviations. */
export function filterTimeZones(
  options: readonly TimeZoneOption[],
  query: string
): TimeZoneOption[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) {
    return [...options]
  }
  return options.filter((option) => {
    const haystack =
      `${option.zone} ${option.city} ${option.region} ${option.abbreviations}`.toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
}
