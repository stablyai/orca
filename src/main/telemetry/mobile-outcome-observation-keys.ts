import {
  MOBILE_OUTCOME_COUNTER_KEYS,
  MOBILE_OUTCOME_FAILURE_REASONS,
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
export function isInstallIdInMobileOutcomeSample(installId: string | null | undefined): boolean {
  return typeof installId === 'string' && SAMPLE_PREFIX_RE.test(installId.slice(0, 2).toLowerCase())
}

export function utcDayString(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

export function isValidUtcDay(value: unknown): value is string {
  if (typeof value !== 'string' || !UTC_DAY_RE.test(value)) {
    return false
  }
  const parsed = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

export function mobileOutcomeCounterKey(observation: unknown): MobileOutcomeCounterKey | null {
  if (!observation || typeof observation !== 'object' || Array.isArray(observation)) {
    return null
  }
  const entries = Object.entries(observation)
  let feature: unknown
  let result: unknown
  let reason: unknown
  for (const [key, value] of entries) {
    if (key === 'feature') {
      feature = value
    } else if (key === 'result') {
      result = value
    } else if (key === 'reason') {
      reason = value
    } else {
      return null
    }
  }
  if (typeof feature !== 'string' || !Object.hasOwn(MOBILE_OUTCOME_FAILURE_REASONS, feature)) {
    return null
  }
  if (result === 'success') {
    return entries.length === 2 ? (COUNTER_KEY_MAP.get(`${feature}_success`) ?? null) : null
  }
  if (result === 'failure') {
    if (entries.length !== 3 || typeof reason !== 'string') {
      return null
    }
    return COUNTER_KEY_MAP.get(`${feature}_failure_${reason}`) ?? null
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
