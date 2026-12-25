const SOLAR_TERM_NAMES = [
  '小寒',
  '大寒',
  '立春',
  '雨水',
  '惊蛰',
  '春分',
  '清明',
  '谷雨',
  '立夏',
  '小满',
  '芒种',
  '夏至',
  '小暑',
  '大暑',
  '立秋',
  '处暑',
  '白露',
  '秋分',
  '寒露',
  '霜降',
  '立冬',
  '小雪',
  '大雪',
  '冬至'
] as const

const SOLAR_TERMS_YEAR_CACHE = new Map<number, Map<string, string>>()

const DEG_TO_RAD = Math.PI / 180
const BEIJING_UTC_OFFSET_MS = 8 * 3_600_000
const JD_UNIX_EPOCH = 2_440_587.5

// NASA Espenak & Meeus polynomial Delta-T (seconds) for 1900..2100.
function estimateDeltaTSeconds(year: number): number {
  if (year < 1920) {
    const t = year - 1900
    return -2.79 + 1.494119 * t - 0.0598939 * t ** 2 + 0.0061966 * t ** 3 - 0.000197 * t ** 4
  }
  if (year < 1941) {
    const t = year - 1920
    return 21.2 + 0.84493 * t - 0.0761 * t ** 2 + 0.0020936 * t ** 3
  }
  if (year < 1961) {
    const t = year - 1950
    return 29.07 + 0.407 * t - t ** 2 / 233 + t ** 3 / 2547
  }
  if (year < 1986) {
    const t = year - 1975
    return 45.45 + 1.067 * t - t ** 2 / 260 - t ** 3 / 718
  }
  if (year < 2005) {
    const t = year - 2000
    return (
      63.86 +
      0.3345 * t -
      0.060374 * t ** 2 +
      0.0017275 * t ** 3 +
      0.000651814 * t ** 4 +
      0.00002373599 * t ** 5
    )
  }
  if (year < 2050) {
    const t = year - 2000
    return 62.92 + 0.32217 * t + 0.005589 * t ** 2
  }
  const t = (year - 1820) / 100
  return -20 + 32 * t ** 2 - 0.5628 * (2150 - year)
}

// Apparent geocentric ecliptic longitude of the Sun (Meeus Ch. 25, degrees in [0, 360)).
function apparentSolarLongitudeDeg(jde: number): number {
  const T = (jde - 2_451_545) / 36_525
  const l0 = 280.46646 + 36_000.76983 * T + 0.0003032 * T * T
  const mRad = (357.52911 + 35_999.05029 * T - 0.0001537 * T * T) * DEG_TO_RAD
  const center =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(mRad) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * mRad) +
    0.000289 * Math.sin(3 * mRad)
  const omegaRad = (125.04 - 1_934.136 * T) * DEG_TO_RAD
  const apparent = l0 + center - 0.00569 - 0.00478 * Math.sin(omegaRad)
  return ((apparent % 360) + 360) % 360
}

function getYearSolarTermsMap(year: number): Map<string, string> {
  const cached = SOLAR_TERMS_YEAR_CACHE.get(year)
  if (cached) {
    return cached
  }
  const map = new Map<string, string>()
  const deltaTDays = estimateDeltaTSeconds(year) / 86_400
  for (let idx = 0; idx < 24; idx += 1) {
    const targetLon = (285 + idx * 15) % 360
    const approxMonthIndex = Math.floor(idx / 2)
    const approxDay = idx % 2 === 0 ? 6 : 21
    let jde = Date.UTC(year, approxMonthIndex, approxDay) / 86_400_000 + JD_UNIX_EPOCH
    for (let iter = 0; iter < 6; iter += 1) {
      const diff = ((targetLon - apparentSolarLongitudeDeg(jde) + 540) % 360) - 180
      jde += (diff / 360) * 365.2422
    }
    const utcMs = (jde - deltaTDays - JD_UNIX_EPOCH) * 86_400_000
    const bjt = new Date(utcMs + BEIJING_UTC_OFFSET_MS)
    const key = `${bjt.getUTCMonth() + 1}-${bjt.getUTCDate()}`
    const name = SOLAR_TERM_NAMES[idx]
    if (name) {
      map.set(key, name)
    }
  }
  SOLAR_TERMS_YEAR_CACHE.set(year, map)
  return map
}

export function getSolarTerm(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2100) {
    return null
  }
  return getYearSolarTermsMap(year).get(`${month}-${day}`) ?? null
}
