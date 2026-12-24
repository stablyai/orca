import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import {
  MOBILE_OUTCOME_COUNTER_KEYS,
  MOBILE_OUTCOME_FAILURE_REASONS,
  MOBILE_OUTCOME_SAMPLE_RATE,
  type MobileOutcomeCounterKey,
  type MobileOutcomeFailureReason,
  type MobileOutcomeObservation
} from '../../shared/rpc-contract/client-ui/client-events-params'
import type { Store } from '../persistence/loading-store/store'
import type { MobileSocketTransportMetadata } from '../runtime/rpc/mobile/mobile-socket-transport'
import type { E2EEAuthenticatedDevice } from '../runtime/rpc/server/mobile-e2ee-authenticated-device'
import type { DeviceRegistry } from '../runtime/rpc/server/pairing/device-registry'
import { isBeforeSharingResumed } from './consent'

type DailyRow = EventProps<'mobile_outcomes_daily'>
type SettingsStore = Pick<Store, 'getSettings' | 'updateSettings'>
type Telemetry = NonNullable<ReturnType<Store['getSettings']>['telemetry']>
type EmitDailyRow = (name: 'mobile_outcomes_daily', row: DailyRow) => boolean
type Counts = Partial<Record<MobileOutcomeCounterKey, number>>

export const MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP = 1_000
export const MOBILE_OUTCOMES_MAX_COUNT = 1_000_000

const SAMPLE_PREFIX_RE = /^0[0-7]$/
const UTC_DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const COUNTER_KEY_MAP: ReadonlyMap<string, MobileOutcomeCounterKey> = new Map(
  MOBILE_OUTCOME_COUNTER_KEYS.map((key) => [key, key])
)

let processObservationCount = 0
let boundSession: {
  store: SettingsStore
  emit: EmitDailyRow
  isEnabled: () => boolean
} | null = null

export function resetMobileOutcomeRollupForSession(): void {
  processObservationCount = 0
}

export function bindSession(
  store: SettingsStore,
  emit: EmitDailyRow,
  isEnabled: () => boolean
): void {
  boundSession = { store, emit, isEnabled }
  resetMobileOutcomeRollupForSession()
}

export function flush(now: number): boolean {
  return (
    !boundSession ||
    flushMobileOutcomes(now, boundSession.store, boundSession.emit, boundSession.isEnabled)
  )
}

export function isMobileOutcomeSampled(): boolean {
  return (
    Boolean(boundSession?.isEnabled()) &&
    isInstallIdInMobileOutcomeSample(boundSession?.store.getSettings().telemetry?.installId)
  )
}

export function recordMobileOutcome(observation: MobileOutcomeObservation): boolean {
  if (!boundSession) {
    return false
  }
  try {
    const { store, emit, isEnabled } = boundSession
    return rollUpMobileOutcome(observation, Date.now(), store, emit, isEnabled)
  } catch {
    return false
  }
}

/** Single-shot observer for non-carrier relay sockets; ignores post-ready and intentional closes. */
export function createRelayConnectOutcomeObserver(
  metadata: MobileSocketTransportMetadata,
  deviceRegistry: Pick<DeviceRegistry, 'getDevice'>
): {
  onReady: (device: E2EEAuthenticatedDevice) => void
  onError: (handshakeFailure?: MobileOutcomeFailureReason<'relay_connect'>) => void
} {
  const observe = metadata.transport === 'relay' && !metadata.carrier
  let observed = false
  const isRegisteredDirectMobile = (deviceId: string): boolean => {
    const registered = deviceRegistry.getDevice(deviceId)
    return registered?.scope === 'mobile' && !registered.parentDeviceId
  }
  return {
    onReady: (device) => {
      if (!observe || observed) {
        return
      }
      observed = true
      if (
        device.scope === 'mobile' &&
        !device.botShare &&
        !device.parentDeviceId &&
        isRegisteredDirectMobile(device.deviceId)
      ) {
        recordMobileOutcome({ feature: 'relay_connect', result: 'success' })
      }
    },
    onError: (handshakeFailure) => {
      if (!observe || observed || !handshakeFailure) {
        return
      }
      observed = true
      if (
        handshakeFailure === 'registry_unavailable' ||
        (metadata.transport === 'relay' && isRegisteredDirectMobile(metadata.relayDeviceId))
      ) {
        recordMobileOutcome({
          feature: 'relay_connect',
          result: 'failure',
          reason: handshakeFailure
        })
      }
    }
  }
}

/** Stable 8/256 (3.125%) cohort derived from the first byte of installId (hex 00-07). */
export function isInstallIdInMobileOutcomeSample(installId: string | null | undefined): boolean {
  return typeof installId === 'string' && SAMPLE_PREFIX_RE.test(installId.slice(0, 2).toLowerCase())
}

function utcDayString(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

function isValidUtcDay(value: unknown): value is string {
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

function parseSavedCounts(raw: unknown): Counts | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const clean: Counts = {}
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

function saveMobileOutcomes(
  store: SettingsStore,
  telemetry: Telemetry,
  mobileOutcomes: Telemetry['mobileOutcomes']
): boolean {
  try {
    // Pass the property explicitly so settings-update's shallow merge overwrites cleared state.
    store.updateSettings({ telemetry: { ...telemetry, mobileOutcomes } })
    return true
  } catch (err) {
    console.warn('[telemetry] failed to save mobile outcome counts', err)
    return false
  }
}

function clearSavedCounts(
  store: SettingsStore,
  telemetry: Telemetry,
  lastEmittedDay: string | undefined
): boolean {
  return saveMobileOutcomes(
    store,
    telemetry,
    lastEmittedDay !== undefined ? { lastEmittedDay } : undefined
  )
}

/** Sends a completed UTC day's counts, cleared first; returns false when state could not be cleared. */
export function flushMobileOutcomes(
  now: number,
  store: SettingsStore | null,
  emit: EmitDailyRow,
  isEnabled: () => boolean
): boolean {
  if (!store || !isEnabled()) {
    return true
  }
  const telemetry = store.getSettings().telemetry
  if (!telemetry || !isInstallIdInMobileOutcomeSample(telemetry.installId)) {
    return true
  }
  const saved = telemetry.mobileOutcomes
  if (!saved || (saved.usageDay === undefined && saved.counts === undefined)) {
    return true
  }
  const lastEmittedDay = isValidUtcDay(saved.lastEmittedDay) ? saved.lastEmittedDay : undefined
  const parsedCounts = isValidUtcDay(saved.usageDay) ? parseSavedCounts(saved.counts) : null
  if (!isValidUtcDay(saved.usageDay) || parsedCounts === null) {
    return clearSavedCounts(store, telemetry, lastEmittedDay)
  }
  const today = utcDayString(now)
  if (saved.usageDay >= today) {
    return true
  }
  if (
    Object.keys(parsedCounts).length === 0 ||
    (lastEmittedDay !== undefined && saved.usageDay <= lastEmittedDay) ||
    isBeforeSharingResumed(telemetry, saved.usageDay)
  ) {
    return clearSavedCounts(store, telemetry, lastEmittedDay)
  }
  if (!clearSavedCounts(store, telemetry, saved.usageDay)) {
    return false
  }
  emit('mobile_outcomes_daily', {
    usage_day: saved.usageDay,
    sample_rate: MOBILE_OUTCOME_SAMPLE_RATE,
    ...parsedCounts
  })
  return true
}

/** Folds one validated outcome into today's sampled daily summary. */
export function rollUpMobileOutcome(
  observation: unknown,
  now: number,
  store: SettingsStore | null,
  emit: EmitDailyRow,
  isEnabled: () => boolean
): boolean {
  if (!store || !isEnabled()) {
    return false
  }
  const telemetry = store.getSettings().telemetry
  if (!telemetry || !isInstallIdInMobileOutcomeSample(telemetry.installId)) {
    return false
  }
  const key = mobileOutcomeCounterKey(observation)
  if (!key) {
    return false
  }
  if (processObservationCount >= MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP) {
    return false
  }
  processObservationCount += 1
  if (!flushMobileOutcomes(now, store, emit, isEnabled)) {
    return false
  }
  const current = store.getSettings().telemetry
  if (!current) {
    return false
  }
  const today = utcDayString(now)
  const saved = current.mobileOutcomes
  const lastEmittedDay = isValidUtcDay(saved?.lastEmittedDay) ? saved.lastEmittedDay : undefined
  if (lastEmittedDay !== undefined && today <= lastEmittedDay) {
    return false
  }
  if (saved?.usageDay !== undefined && isValidUtcDay(saved.usageDay) && saved.usageDay > today) {
    return false
  }
  const existingCounts = saved?.usageDay === today ? (parseSavedCounts(saved.counts) ?? {}) : {}
  const nextCounts: Counts = {
    ...existingCounts,
    [key]: Math.min(MOBILE_OUTCOMES_MAX_COUNT, (existingCounts[key] ?? 0) + 1)
  }
  return saveMobileOutcomes(store, current, {
    ...(lastEmittedDay !== undefined ? { lastEmittedDay } : {}),
    usageDay: today,
    counts: nextCounts
  })
}
