import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import {
  MOBILE_OUTCOME_SAMPLE_RATE,
  type MobileOutcomeFailureReason,
  type MobileOutcomeObservation
} from '../../shared/rpc-contract/client-ui/client-events-params'
import type { Store } from '../persistence/loading-store/store'
import type { MobileSocketTransportMetadata } from '../runtime/rpc/mobile/mobile-socket-transport'
import type { E2EEAuthenticatedDevice } from '../runtime/rpc/server/mobile-e2ee-authenticated-device'
import type { DeviceRegistry } from '../runtime/rpc/server/pairing/device-registry'
import { isBeforeSharingResumed } from './consent'
import {
  MOBILE_OUTCOMES_MAX_COUNT,
  isInstallIdInMobileOutcomeSample,
  isValidUtcDay,
  mobileOutcomeCounterKey,
  parseSavedCounts,
  utcDayString
} from './mobile-outcome-observation-keys'

export { MOBILE_OUTCOMES_MAX_COUNT, isInstallIdInMobileOutcomeSample, mobileOutcomeCounterKey }

type DailyRow = EventProps<'mobile_outcomes_daily'>
type SettingsStore = Pick<Store, 'getSettings' | 'updateSettings' | 'flushPendingOrThrowAsync'>
type Telemetry = NonNullable<ReturnType<Store['getSettings']>['telemetry']>
type EmitDailyRow = (name: 'mobile_outcomes_daily', row: DailyRow) => boolean

export const MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP = 1_000
let processObservationCount = 0
let sessionEpoch = 0
const inFlightFlushes = new WeakMap<SettingsStore, Promise<boolean>>()
let boundSession: { store: SettingsStore; emit: EmitDailyRow; isEnabled: () => boolean } | null =
  null

export function resetMobileOutcomeRollupForSession(): void {
  processObservationCount = 0
  sessionEpoch += 1
}

export function bindSession(
  store: SettingsStore,
  emit: EmitDailyRow,
  isEnabled: () => boolean
): void {
  boundSession = { store, emit, isEnabled }
  resetMobileOutcomeRollupForSession()
}

export const flush = (now: number): Promise<boolean> =>
  boundSession
    ? flushMobileOutcomes(now, boundSession.store, boundSession.emit, boundSession.isEnabled)
    : Promise.resolve(true)

export const TELEMETRY_OPT_OUT_PERSIST_FAILED = 'telemetry_opt_out_persist_failed'
export async function persistOptOut(
  store: Partial<SettingsStore>,
  optedIn: boolean
): Promise<void> {
  if (optedIn || typeof store.flushPendingOrThrowAsync !== 'function') {
    return
  }
  try {
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
  } catch {
    console.warn('[telemetry] failed to persist telemetry opt-out')
    throw new Error(TELEMETRY_OPT_OUT_PERSIST_FAILED)
  }
}

export const isMobileOutcomeSampled = (): boolean =>
  Boolean(boundSession && getSampledTelemetry(boundSession.store, boundSession.isEnabled))
export function recordMobileOutcome(observation: MobileOutcomeObservation): boolean {
  try {
    const s = boundSession
    return s ? rollUpMobileOutcome(observation, Date.now(), s.store, s.emit, s.isEnabled) : false
  } catch {
    return false
  }
}
function canAdmitMobileOutcome(): boolean {
  const s = boundSession
  const t = s && getSampledTelemetry(s.store, s.isEnabled)
  if (!s || !t || processObservationCount < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP) {
    return Boolean(t)
  }
  const [day, now] = [t.mobileOutcomes?.usageDay, Date.now()]
  if (isValidUtcDay(day) && utcDayString(now) > day) {
    startFlushMobileOutcomes(now, s.store, s.emit, s.isEnabled)
  }
  return false
}

/** Single-shot observer keyed to the relay socket; ignores post-ready, duplicate frames, and unadmitted hosts. */
export function createRelayConnectOutcomeObserver(
  socket: object,
  observedSockets: WeakSet<object>,
  metadata: MobileSocketTransportMetadata,
  deviceRegistry: Pick<DeviceRegistry, 'getDevice'>
): {
  onReady: (device: E2EEAuthenticatedDevice) => void
  onError: (handshakeFailure?: MobileOutcomeFailureReason<'relay_connect'>) => void
} {
  const observe = metadata.transport === 'relay' && !metadata.carrier
  const claim = (): boolean => {
    if (!observe || observedSockets.has(socket)) {
      return false
    }
    observedSockets.add(socket)
    return true
  }
  return {
    onReady: (device) => {
      const ok = device.scope === 'mobile' && !device.botShare && !device.parentDeviceId
      if (claim() && ok && canAdmitMobileOutcome()) {
        recordMobileOutcome({ feature: 'relay_connect', result: 'success' })
      }
    },
    onError: (reason) => {
      if (!reason || !claim() || !canAdmitMobileOutcome()) {
        return
      }
      const reg =
        reason === 'registry_unavailable' || metadata.transport !== 'relay'
          ? null
          : deviceRegistry.getDevice(metadata.relayDeviceId)
      if (reason === 'registry_unavailable' || (reg?.scope === 'mobile' && !reg.parentDeviceId)) {
        recordMobileOutcome({ feature: 'relay_connect', result: 'failure', reason })
      }
    }
  }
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
  } catch {
    console.warn('[telemetry] failed to save mobile outcome counts')
    return false
  }
}

const getSampledTelemetry = (
  store: SettingsStore | null,
  isEnabled: () => boolean
): Telemetry | null => {
  const telemetry = store && isEnabled() ? store.getSettings().telemetry : undefined
  return telemetry && isInstallIdInMobileOutcomeSample(telemetry.installId) ? telemetry : null
}

async function persistAndEmitDailyRow(
  store: SettingsStore,
  emit: EmitDailyRow,
  isEnabled: () => boolean,
  row: DailyRow,
  epoch: number
): Promise<boolean> {
  try {
    if (typeof store.flushPendingOrThrowAsync !== 'function') {
      return false
    }
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
  } catch {
    console.warn('[telemetry] failed to persist mobile outcome cursor')
    return false
  }
  const latest = getSampledTelemetry(store, isEnabled)
  if (sessionEpoch !== epoch || !latest || isBeforeSharingResumed(latest, row.usage_day)) {
    return false
  }
  try {
    emit('mobile_outcomes_daily', row)
    return true
  } catch {
    return false
  }
}

function startFlushMobileOutcomes(
  now: number,
  store: SettingsStore | null,
  emit: EmitDailyRow,
  isEnabled: () => boolean
): boolean | Promise<boolean> {
  if (!store) {
    return true
  }
  const existing = inFlightFlushes.get(store)
  if (existing) {
    return existing
  }
  const telemetry = getSampledTelemetry(store, isEnabled)
  const saved = telemetry?.mobileOutcomes
  if (!telemetry || !saved || (saved.usageDay === undefined && saved.counts === undefined)) {
    return true
  }
  const lastEmittedDay = isValidUtcDay(saved.lastEmittedDay) ? saved.lastEmittedDay : undefined
  const usageDay = isValidUtcDay(saved.usageDay) ? saved.usageDay : null
  const parsedCounts = usageDay ? parseSavedCounts(saved.counts) : null
  if (usageDay && parsedCounts && usageDay >= utcDayString(now)) {
    return true
  }
  if (
    !usageDay ||
    !parsedCounts ||
    Object.keys(parsedCounts).length === 0 ||
    (lastEmittedDay !== undefined && usageDay <= lastEmittedDay) ||
    isBeforeSharingResumed(telemetry, usageDay)
  ) {
    return saveMobileOutcomes(store, telemetry, lastEmittedDay ? { lastEmittedDay } : undefined)
  }
  if (!saveMobileOutcomes(store, telemetry, { lastEmittedDay: usageDay })) {
    return false
  }
  const row: DailyRow = {
    usage_day: usageDay,
    sample_rate: MOBILE_OUTCOME_SAMPLE_RATE,
    ...parsedCounts
  }
  const pending = persistAndEmitDailyRow(store, emit, isEnabled, row, sessionEpoch).finally(() => {
    if (inFlightFlushes.get(store) === pending) {
      inFlightFlushes.delete(store)
    }
  })
  inFlightFlushes.set(store, pending)
  return pending
}

/** Durably clears a completed UTC day's counts before emitting; returns false if persistence fails. */
export const flushMobileOutcomes = (
  now: number,
  store: SettingsStore | null,
  emit: EmitDailyRow,
  isEnabled: () => boolean
): Promise<boolean> => Promise.resolve(startFlushMobileOutcomes(now, store, emit, isEnabled))

/** Folds one validated outcome into today's sampled daily summary. */
export function rollUpMobileOutcome(
  observation: unknown,
  now: number,
  store: SettingsStore | null,
  emit: EmitDailyRow,
  isEnabled: () => boolean
): boolean {
  const telemetry = store ? getSampledTelemetry(store, isEnabled) : null
  const key = telemetry ? mobileOutcomeCounterKey(observation) : null
  if (!store || !telemetry || !key) {
    return false
  }
  const today = utcDayString(now)
  if (processObservationCount >= MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP) {
    const savedUsageDay = telemetry.mobileOutcomes?.usageDay
    if (isValidUtcDay(savedUsageDay) && today > savedUsageDay) {
      startFlushMobileOutcomes(now, store, emit, isEnabled)
    }
    return false
  }
  processObservationCount += 1
  const started = startFlushMobileOutcomes(now, store, emit, isEnabled)
  if (started === false) {
    return false
  }
  const current = store.getSettings().telemetry
  const saved = current?.mobileOutcomes
  const savedDay = saved?.usageDay
  const lastEmittedDay = isValidUtcDay(saved?.lastEmittedDay) ? saved.lastEmittedDay : undefined
  if (
    !current ||
    (started !== true && isValidUtcDay(savedDay) && savedDay < today) ||
    (lastEmittedDay !== undefined && today <= lastEmittedDay) ||
    (isValidUtcDay(savedDay) && savedDay > today)
  ) {
    return false
  }
  const counts = savedDay === today ? (parseSavedCounts(saved?.counts) ?? {}) : {}
  return saveMobileOutcomes(store, current, {
    ...(lastEmittedDay !== undefined ? { lastEmittedDay } : {}),
    usageDay: today,
    counts: { ...counts, [key]: Math.min(MOBILE_OUTCOMES_MAX_COUNT, (counts[key] ?? 0) + 1) }
  })
}
