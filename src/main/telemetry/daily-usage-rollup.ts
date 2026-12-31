import {
  FEATURE_INTERACTION_IDS,
  type FeatureInteractionId
} from '#shared/feature-education/interactions/feature-interaction-catalog'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  AGENT_KIND_VALUES,
  type AgentKind
} from '#shared/telemetry/schemas/telemetry-property-schemas'
import {
  agentStartedKindField,
  DAILY_USAGE_MAX_COUNT,
  type UsageDailyProps
} from '#shared/telemetry/schemas/telemetry-usage-daily-event-schema'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'
import type { EventName } from '#shared/telemetry/telemetry-event-classification'
import type { TelemetrySettings } from '#shared/telemetry/telemetry-settings-types'
import type { Store } from '../persistence/loading-store/store'
import { isDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { isBeforeSharingResumed, resolveConsent } from './consent'

const DAY_MS = 86_400_000
const CHECKPOINT_INTERVAL_MS = 5 * 60_000

type ScalarField = 'nativeChatMessages' | 'workspacesCreated' | 'mobileSessionsOpened'

const SCALAR_EVENT_FIELD = new Map<EventName, ScalarField>([
  ['native_chat_message_sent', 'nativeChatMessages'],
  ['workspace_created', 'workspacesCreated'],
  ['mobile_session_opened', 'mobileSessionsOpened']
])
const SCALAR_WIRE_KEYS: readonly [ScalarField, keyof UsageDailyProps][] = [
  ['nativeChatMessages', 'native_chat_messages'],
  ['workspacesCreated', 'workspaces_created'],
  ['mobileSessionsOpened', 'mobile_sessions_opened']
]
const AGENT_KIND_SET: ReadonlySet<string> = new Set(AGENT_KIND_VALUES)
const FEATURE_INTERACTION_SET: ReadonlySet<string> = new Set(FEATURE_INTERACTION_IDS)

type DailyUsageBucket = {
  agentStartsByKind: Partial<Record<AgentKind, number>>
  nativeChatMessages: number
  workspacesCreated: number
  mobileSessionsOpened: number
  featureInteractions: Partial<Record<FeatureInteractionId, number>>
}

type PersistedPending = NonNullable<TelemetrySettings['usageDailyPending']>
type PersistedBucket = PersistedPending['days'][number]
type UsageCheckpointStore = Pick<Store, 'getSettings' | 'updateSettings'> & {
  isWritesFrozen?: () => boolean
}

let activeInstallId: string | null = null
let restored = false
let dirty = false
let lastCheckpointAt = 0
let lastPrunedToday: number | null = null
let lastPrunedClaimedDay: number | null = null
const buckets = new Map<number, DailyUsageBucket>()

export function resetDailyUsageSession(): void {
  activeInstallId = null
  restored = false
  dirty = false
  lastCheckpointAt = 0
  lastPrunedToday = null
  lastPrunedClaimedDay = null
  buckets.clear()
}

export function bindDailyUsageSession(installId: string): void {
  resetDailyUsageSession()
  activeInstallId = installId
}

export const isDailyUsageActive = (): boolean =>
  activeInstallId !== null && isDesktopProfileTelemetryOwner()

export const isCountedUsageEvent = (name: EventName): boolean =>
  isDailyUsageActive() && (name === 'agent_started' || SCALAR_EVENT_FIELD.has(name))

const sanitizePositiveInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value > 0
    ? Math.min(DAILY_USAGE_MAX_COUNT, value)
    : null

function sanitizeMap<K extends string>(
  raw: unknown,
  allowed: ReadonlySet<string>
): { counts: Partial<Record<K, number>>; dropped: boolean; hasEntries: boolean } {
  const counts: Partial<Record<K, number>> = {}
  if (raw === undefined) {
    return { counts, dropped: false, hasEntries: false }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { counts, dropped: true, hasEntries: false }
  }
  let dropped = false
  let hasEntries = false
  for (const [key, value] of Object.entries(raw)) {
    const count = allowed.has(key) ? sanitizePositiveInt(value) : null
    if (count === null) {
      dropped = true
    } else {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: key membership was checked against allowed set.
      counts[key as K] = count
      hasEntries = true
    }
  }
  return { counts, dropped, hasEntries }
}

function hasEntries(map: object): boolean {
  for (const _ in map) {
    return true
  }
  return false
}

const isRetainedDay = (day: number, today: number, claimedDay: number): boolean =>
  day >= today - 1 && day <= today && day > claimedDay

const createEmptyBucket = (): DailyUsageBucket => ({
  agentStartsByKind: {},
  nativeChatMessages: 0,
  workspacesCreated: 0,
  mobileSessionsOpened: 0,
  featureInteractions: {}
})

function pruneAndRotate(today: number, claimedDay: number): void {
  if (lastPrunedToday === today && lastPrunedClaimedDay === claimedDay) {
    return
  }
  for (const [day] of buckets) {
    if (!isRetainedDay(day, today, claimedDay)) {
      buckets.delete(day)
      dirty = true
    }
  }
  lastPrunedToday = today
  lastPrunedClaimedDay = claimedDay
}

function ensureRestored(settings: GlobalSettings, installId: string, today: number): boolean {
  const telemetry = settings.telemetry
  if (!telemetry || activeInstallId !== installId || telemetry.installId !== installId) {
    return false
  }
  const claimedDay = telemetry.usageDailyDay ?? -1
  if (!restored) {
    restored = true
    lastPrunedToday = null
    lastPrunedClaimedDay = null
    const saved = telemetry.usageDailyPending
    if (saved && typeof saved === 'object') {
      if (saved.installId !== installId || !Array.isArray(saved.days)) {
        dirty = true
      } else {
        for (const entry of saved.days) {
          if (
            !entry ||
            typeof entry !== 'object' ||
            !Number.isInteger(entry.day) ||
            !isRetainedDay(entry.day, today, claimedDay) ||
            buckets.has(entry.day)
          ) {
            dirty = true
            continue
          }
          const starts = sanitizeMap<AgentKind>(entry.agentStartsByKind, AGENT_KIND_SET)
          const features = sanitizeMap<FeatureInteractionId>(
            entry.featureInteractions,
            FEATURE_INTERACTION_SET
          )
          const bucket = createEmptyBucket()
          bucket.agentStartsByKind = starts.counts
          bucket.featureInteractions = features.counts
          let hasData = starts.hasEntries || features.hasEntries
          let dropped = starts.dropped || features.dropped
          for (const [k] of SCALAR_WIRE_KEYS) {
            const value = sanitizePositiveInt(entry[k])
            if (value !== null) {
              bucket[k] = value
              hasData = true
            } else if (entry[k] !== undefined) {
              dropped = true
            }
          }
          if (!hasData || dropped) {
            dirty = true
          }
          if (hasData) {
            buckets.set(entry.day, bucket)
          }
        }
      }
    }
  }
  pruneAndRotate(today, claimedDay)
  return true
}

function bumpMap<K extends string>(map: Partial<Record<K, number>>, key: K): boolean {
  const prev = map[key] ?? 0
  if (prev >= DAILY_USAGE_MAX_COUNT) {
    return false
  }
  map[key] = prev + 1
  return true
}

function mutateToday(
  settings: GlobalSettings,
  installId: string,
  now: number,
  apply: (bucket: DailyUsageBucket) => boolean
): void {
  const today = utcDayIndex(now)
  if (!isDailyUsageActive() || !ensureRestored(settings, installId, today)) {
    return
  }
  if (today <= (settings.telemetry?.usageDailyDay ?? -1)) {
    return
  }
  const existing = buckets.get(today)
  const bucket = existing ?? createEmptyBucket()
  if (apply(bucket)) {
    if (!existing) {
      buckets.set(today, bucket)
    }
    dirty = true
  }
}

export function recordUsageEvent(
  name: EventName,
  props: Readonly<Record<string, unknown>>,
  settings: GlobalSettings,
  installId: string,
  now = Date.now()
): void {
  if (name === 'agent_started') {
    const rawKind = props.agent_kind
    if (typeof rawKind === 'string' && AGENT_KIND_SET.has(rawKind)) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rawKind is in AGENT_KIND_SET.
      const kind = rawKind as AgentKind
      mutateToday(settings, installId, now, (b) => bumpMap(b.agentStartsByKind, kind))
    }
    return
  }
  const field = SCALAR_EVENT_FIELD.get(name)
  if (field) {
    mutateToday(settings, installId, now, (b) => {
      if (b[field] >= DAILY_USAGE_MAX_COUNT) {
        return false
      }
      b[field] += 1
      return true
    })
  }
}

export function recordFeatureInteractionUsage(
  id: string,
  settings: GlobalSettings,
  installId: string,
  now = Date.now()
): void {
  if (!FEATURE_INTERACTION_SET.has(id)) {
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: id is in FEATURE_INTERACTION_SET.
  const featureId = id as FeatureInteractionId
  mutateToday(settings, installId, now, (bucket) => bumpMap(bucket.featureInteractions, featureId))
}

export function clearPendingDailyUsage(store?: UsageCheckpointStore | null): void {
  buckets.clear()
  dirty = false
  restored = true
  lastPrunedToday = null
  lastPrunedClaimedDay = null
  try {
    const telemetry = store && !store.isWritesFrozen?.() ? store.getSettings().telemetry : undefined
    if (store && telemetry?.usageDailyPending !== undefined) {
      store.updateSettings({ telemetry: { ...telemetry, usageDailyPending: undefined } })
    }
  } catch (err) {
    console.warn('[telemetry] failed to clear pending daily usage', err)
  }
}

function buildUsageDailyPayload(usageDay: string, b: DailyUsageBucket): UsageDailyProps | null {
  const payload: Record<string, unknown> = { usage_day: usageDay }
  let hasData = false
  let startsTotal = 0
  for (const [kind, count] of Object.entries(b.agentStartsByKind)) {
    if (count && count > 0) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys are validated AgentKind values.
      payload[agentStartedKindField(kind as AgentKind)] = count
      startsTotal = Math.min(DAILY_USAGE_MAX_COUNT, startsTotal + count)
    }
  }
  if (startsTotal > 0) {
    payload.agent_starts_total = startsTotal
    hasData = true
  }
  for (const [field, wireKey] of SCALAR_WIRE_KEYS) {
    if (b[field] > 0) {
      payload[wireKey] = b[field]
      hasData = true
    }
  }
  if (hasEntries(b.featureInteractions)) {
    payload.feature_interactions = { ...b.featureInteractions }
    hasData = true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fields match usageDailySchema and track() revalidates.
  return hasData ? (payload as UsageDailyProps) : null
}

export function readYesterdayUsageDaily(
  settings: GlobalSettings,
  yesterday: number
): { day: number; installId: string; payload: UsageDailyProps } | null {
  const installId = settings.telemetry?.installId
  const bucket =
    installId && isDailyUsageActive() && ensureRestored(settings, installId, yesterday + 1)
      ? buckets.get(yesterday)
      : undefined
  const payload = bucket
    ? buildUsageDailyPayload(new Date(yesterday * DAY_MS).toISOString().slice(0, 10), bucket)
    : null
  return payload && installId ? { day: yesterday, installId, payload } : null
}

export function prunePersistedUsageDailyThroughDay(
  telemetry: TelemetrySettings,
  claimedDay: number
): Partial<TelemetrySettings> {
  const saved = telemetry.usageDailyPending
  if (!saved) {
    return {}
  }
  const remaining =
    saved.installId === telemetry.installId && Array.isArray(saved.days)
      ? saved.days.filter((entry) => entry.day > claimedDay)
      : []
  return {
    usageDailyPending:
      remaining.length > 0 ? { installId: telemetry.installId, days: remaining } : undefined
  }
}

export function consumeClaimedUsageDay(day: number, installId: string): boolean {
  if (!isDailyUsageActive() || activeInstallId !== installId) {
    return false
  }
  buckets.delete(day)
  return true
}

function serializePendingState(installId: string): PersistedPending | undefined {
  const days = [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([day, b]): PersistedBucket => {
      const entry: PersistedBucket = { day }
      if (hasEntries(b.agentStartsByKind)) {
        entry.agentStartsByKind = { ...b.agentStartsByKind }
      }
      if (hasEntries(b.featureInteractions)) {
        entry.featureInteractions = { ...b.featureInteractions }
      }
      for (const [f] of SCALAR_WIRE_KEYS) {
        if (b[f] > 0) {
          entry[f] = b[f]
        }
      }
      return entry
    })
  return days.length > 0 ? { installId, days } : undefined
}

export function canReplayHeldUsageDaily(
  settings: GlobalSettings,
  distinctId: string | undefined,
  expectedInstallId: string | undefined,
  usageDay: unknown
): boolean {
  return (
    typeof distinctId === 'string' &&
    isDesktopProfileTelemetryOwner() &&
    settings.telemetry?.installId === distinctId &&
    expectedInstallId === distinctId &&
    (typeof usageDay !== 'string' || !isBeforeSharingResumed(settings.telemetry, usageDay))
  )
}

export function checkpointDailyUsage(
  store: UsageCheckpointStore | null,
  options?: { force?: boolean; now?: number }
): boolean {
  const now = options?.now ?? Date.now()
  if (
    !store ||
    !dirty ||
    !isDailyUsageActive() ||
    (!options?.force &&
      lastCheckpointAt !== 0 &&
      now >= lastCheckpointAt &&
      now - lastCheckpointAt < CHECKPOINT_INTERVAL_MS)
  ) {
    return false
  }
  try {
    const settings = !store.isWritesFrozen?.() ? store.getSettings() : null
    const telemetry = settings?.telemetry
    if (
      !settings ||
      !telemetry ||
      !activeInstallId ||
      telemetry.installId !== activeInstallId ||
      resolveConsent(settings).effective !== 'enabled'
    ) {
      return false
    }
    pruneAndRotate(utcDayIndex(now), telemetry.usageDailyDay ?? -1)
    store.updateSettings({
      telemetry: { ...telemetry, usageDailyPending: serializePendingState(activeInstallId) }
    })
    dirty = false
    lastCheckpointAt = now
    return true
  } catch (err) {
    console.warn('[telemetry] failed to checkpoint daily usage', err)
    return false
  }
}
