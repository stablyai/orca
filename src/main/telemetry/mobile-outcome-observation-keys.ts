import {
  MOBILE_OUTCOME_COUNTER_KEYS,
  type MobileOutcomeCounterKey
} from '../../shared/rpc-contract/client-ui/client-events-params'

export type MobileOutcomeCounts = Partial<Record<MobileOutcomeCounterKey, number>>

export const MOBILE_OUTCOMES_MAX_COUNT = 1_000_000

const SAMPLE_PREFIX_RE = /^0[0-7]$/
const UTC_DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const COUNTER_KEY_MAP: ReadonlyMap<string, MobileOutcomeCounterKey> = new Map(
  MOBILE_OUTCOME_COUNTER_KEYS.map((key) => [key, key])
)

/** Stable 8/256 (3.125%) cohort derived from the first byte of installId (hex 00-07). */
export const isInstallIdInMobileOutcomeSample = (installId: string | null | undefined): boolean =>
  typeof installId === 'string' && SAMPLE_PREFIX_RE.test(installId.slice(0, 2).toLowerCase())

export const utcDayString = (now: number): string => new Date(now).toISOString().slice(0, 10)

export function isValidUtcDay(value: unknown): value is string {
  const parsed =
    typeof value === 'string' && UTC_DAY_RE.test(value)
      ? Date.parse(`${value}T00:00:00.000Z`)
      : Number.NaN
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

export function mobileOutcomeCounterKey(observation: unknown): MobileOutcomeCounterKey | null {
  if (!observation || typeof observation !== 'object' || Array.isArray(observation)) {
    return null
  }
  const entries = Object.entries(observation)
  const rec = Object.fromEntries(entries)
  if (typeof rec.feature !== 'string') {
    return null
  }
  if (rec.result === 'success' && entries.length === 2) {
    return COUNTER_KEY_MAP.get(`${rec.feature}_success`) ?? null
  }
  if (rec.result === 'failure' && entries.length === 3 && typeof rec.reason === 'string') {
    return COUNTER_KEY_MAP.get(`${rec.feature}_failure_${rec.reason}`) ?? null
  }
  return null
}

export function parseSavedCounts(raw: unknown): MobileOutcomeCounts | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const clean: MobileOutcomeCounts = {}
  for (const [key, value] of Object.entries(raw)) {
    const validKey = COUNTER_KEY_MAP.get(key)
    if (
      !validKey ||
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > MOBILE_OUTCOMES_MAX_COUNT
    ) {
      return null
    }
    clean[validKey] = value
  }
  return clean
}
