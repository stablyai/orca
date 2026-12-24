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
type FlushStart =
  | { kind: 'idle'; ok: boolean }
  | { kind: 'in_flight'; promise: Promise<boolean>; blockedDayRollover: boolean }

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

export function flush(now: number): Promise<boolean> {
  return !boundSession
    ? Promise.resolve(true)
    : flushMobileOutcomes(now, boundSession.store, boundSession.emit, boundSession.isEnabled)
}

export async function persistOptOut(
  store: Partial<SettingsStore>,
  optedIn: boolean
): Promise<void> {
  if (optedIn || typeof store.flushPendingOrThrowAsync !== 'function') {
    return
  }
  await store
    .flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    .catch(() => console.warn('[telemetry] failed to persist telemetry opt-out'))
}

export function isMobileOutcomeSampled(): boolean {
  return (
    Boolean(boundSession?.isEnabled()) &&
    isInstallIdInMobileOutcomeSample(boundSession?.store.getSettings().telemetry?.installId)
  )
}

export function recordMobileOutcome(observation: MobileOutcomeObservation): boolean {
  try {
    if (!boundSession) {
      return false
    }
    const { store, emit, isEnabled } = boundSession
    return rollUpMobileOutcome(observation, Date.now(), store, emit, isEnabled)
  } catch {
    return false
  }
}

const canAdmitMobileOutcome = (): boolean =>
  processObservationCount < MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP && isMobileOutcomeSampled()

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
  return {
    onReady: (device) => {
      if (!observe || observedSockets.has(socket)) {
        return
      }
      observedSockets.add(socket)
      if (
        device.scope === 'mobile' &&
        !device.botShare &&
        !device.parentDeviceId &&
        canAdmitMobileOutcome()
      ) {
        recordMobileOutcome({ feature: 'relay_connect', result: 'success' })
      }
    },
    onError: (handshakeFailure) => {
      if (!observe || !handshakeFailure || observedSockets.has(socket)) {
        return
      }
      observedSockets.add(socket)
      if (!canAdmitMobileOutcome()) {
        return
      }
      const registered =
        handshakeFailure === 'registry_unavailable' || metadata.transport !== 'relay'
          ? null
          : deviceRegistry.getDevice(metadata.relayDeviceId)
      if (
        handshakeFailure === 'registry_unavailable' ||
        (registered?.scope === 'mobile' && !registered.parentDeviceId)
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

function getSampledTelemetry(
  store: SettingsStore | null,
  isEnabled: () => boolean
): Telemetry | null {
  const telemetry = store && isEnabled() ? store.getSettings().telemetry : undefined
  return telemetry && isInstallIdInMobileOutcomeSample(telemetry.installId) ? telemetry : null
}

function clearSavedCounts(
  store: SettingsStore,
  telemetry: Telemetry,
  lastEmittedDay?: string
): boolean {
  return saveMobileOutcomes(store, telemetry, lastEmittedDay ? { lastEmittedDay } : undefined)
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
): FlushStart {
  if (!store) {
    return { kind: 'idle', ok: true }
  }
  const existing = inFlightFlushes.get(store)
  if (existing) {
    const savedDay = getSampledTelemetry(store, isEnabled)?.mobileOutcomes?.usageDay
    return {
      kind: 'in_flight',
      promise: existing,
      blockedDayRollover:
        savedDay !== undefined && isValidUtcDay(savedDay) && savedDay < utcDayString(now)
    }
  }
  const telemetry = getSampledTelemetry(store, isEnabled)
  const saved = telemetry?.mobileOutcomes
  if (!telemetry || !saved || (saved.usageDay === undefined && saved.counts === undefined)) {
    return { kind: 'idle', ok: true }
  }
  const lastEmittedDay = isValidUtcDay(saved.lastEmittedDay) ? saved.lastEmittedDay : undefined
  const usageDay = isValidUtcDay(saved.usageDay) ? saved.usageDay : null
  const parsedCounts = usageDay ? parseSavedCounts(saved.counts) : null
  if (usageDay && parsedCounts && usageDay >= utcDayString(now)) {
    return { kind: 'idle', ok: true }
  }
  if (
    !usageDay ||
    !parsedCounts ||
    Object.keys(parsedCounts).length === 0 ||
    (lastEmittedDay !== undefined && usageDay <= lastEmittedDay) ||
    isBeforeSharingResumed(telemetry, usageDay)
  ) {
    return { kind: 'idle', ok: clearSavedCounts(store, telemetry, lastEmittedDay) }
  }
  if (!clearSavedCounts(store, telemetry, usageDay)) {
    return { kind: 'idle', ok: false }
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
  return { kind: 'in_flight', promise: pending, blockedDayRollover: false }
}

/** Durably clears a completed UTC day's counts before emitting; returns false if persistence fails. */
export function flushMobileOutcomes(
  now: number,
  store: SettingsStore | null,
  emit: EmitDailyRow,
  isEnabled: () => boolean
): Promise<boolean> {
  const started = startFlushMobileOutcomes(now, store, emit, isEnabled)
  return started.kind === 'in_flight' ? started.promise : Promise.resolve(started.ok)
}

/** Folds one validated outcome into today's sampled daily summary. */
export function rollUpMobileOutcome(
  observation: unknown,
  now: number,
  store: SettingsStore | null,
  emit: EmitDailyRow,
  isEnabled: () => boolean
): boolean {
  if (!store || !getSampledTelemetry(store, isEnabled)) {
    return false
  }
  const key = mobileOutcomeCounterKey(observation)
  if (!key || processObservationCount >= MOBILE_OUTCOMES_PROCESS_OBSERVATION_CAP) {
    return false
  }
  processObservationCount += 1
  const started = startFlushMobileOutcomes(now, store, emit, isEnabled)
  if (
    (started.kind === 'idle' && !started.ok) ||
    (started.kind === 'in_flight' && started.blockedDayRollover)
  ) {
    return false
  }
  const current = store.getSettings().telemetry
  if (!current) {
    return false
  }
  const today = utcDayString(now)
  const saved = current.mobileOutcomes
  const lastEmittedDay = isValidUtcDay(saved?.lastEmittedDay) ? saved.lastEmittedDay : undefined
  if (
    (lastEmittedDay !== undefined && today <= lastEmittedDay) ||
    (saved?.usageDay !== undefined && isValidUtcDay(saved.usageDay) && saved.usageDay > today)
  ) {
    return false
  }
  const existingCounts = saved?.usageDay === today ? (parseSavedCounts(saved.counts) ?? {}) : {}
  return saveMobileOutcomes(store, current, {
    ...(lastEmittedDay !== undefined ? { lastEmittedDay } : {}),
    usageDay: today,
    counts: {
      ...existingCounts,
      [key]: Math.min(MOBILE_OUTCOMES_MAX_COUNT, (existingCounts[key] ?? 0) + 1)
    }
  })
}
