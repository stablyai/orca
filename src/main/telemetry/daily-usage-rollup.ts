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
import { resolveConsent } from './consent'

const DAY_MS = 86_400_000
const CHECKPOINT_INTERVAL_MS = 5 * 60_000

const SCALAR_EVENT_FIELD = {
  native_chat_message_sent: 'nativeChatMessages',
  workspace_created: 'workspacesCreated',
  mobile_session_opened: 'mobileSessionsOpened'
} as const
type ScalarField = (typeof SCALAR_EVENT_FIELD)[keyof typeof SCALAR_EVENT_FIELD]

const SCALAR_WIRE_KEYS: readonly [ScalarField, keyof UsageDailyProps][] = [
  ['nativeChatMessages', 'native_chat_messages'],
  ['workspacesCreated', 'workspaces_created'],
  ['mobileSessionsOpened', 'mobile_sessions_opened']
]
const COUNTED_USAGE_EVENTS: ReadonlySet<string> = new Set<EventName>([
  'agent_started',
  'native_chat_message_sent',
  'workspace_created',
  'mobile_session_opened'
])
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
const buckets = new Map<number, DailyUsageBucket>()

export function resetDailyUsageSession(): void {
  activeInstallId = null
  restored = false
  dirty = false
  lastCheckpointAt = 0
  buckets.clear()
}

export function bindDailyUsageSession(installId: string): void {
  resetDailyUsageSession()
  activeInstallId = installId
}

export const isDailyUsageActive = (): boolean =>
  activeInstallId !== null && isDesktopProfileTelemetryOwner()

export const isCountedUsageEvent = (name: EventName): boolean =>
  isDailyUsageActive() && COUNTED_USAGE_EVENTS.has(name)

const sanitizePositiveInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value > 0
    ? Math.min(DAILY_USAGE_MAX_COUNT, value)
    : null

function sanitizeMap<K extends string>(
  raw: unknown,
  allowed: ReadonlySet<string>
): { counts: Partial<Record<K, number>>; dropped: boolean } {
  const counts: Partial<Record<K, number>> = {}
  if (raw === undefined) {
    return { counts, dropped: false }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { counts, dropped: true }
  }
  let dropped = false
  for (const [key, value] of Object.entries(raw)) {
    const count = allowed.has(key) ? sanitizePositiveInt(value) : null
    if (count === null) {
      dropped = true
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: key membership was checked against allowed set.
    counts[key as K] = count
  }
  return { counts, dropped }
}

const isNonEmptyBucket = (b: DailyUsageBucket): boolean =>
  b.nativeChatMessages > 0 ||
  b.workspacesCreated > 0 ||
  b.mobileSessionsOpened > 0 ||
  Object.keys(b.agentStartsByKind).length > 0 ||
  Object.keys(b.featureInteractions).length > 0

function pruneAndRotate(today: number, claimedDay: number): void {
  const yesterday = today - 1
  for (const [day, bucket] of buckets) {
    if (day < yesterday || day > today || day <= claimedDay || !isNonEmptyBucket(bucket)) {
      buckets.delete(day)
      dirty = true
    }
  }
}

function ensureRestored(settings: GlobalSettings, installId: string, today: number): boolean {
  const telemetry = settings.telemetry
  if (!telemetry || activeInstallId !== installId || telemetry.installId !== installId) {
    return false
  }
  const claimedDay = telemetry.usageDailyDay ?? -1
  if (!restored) {
    restored = true
    const saved = telemetry.usageDailyPending
    if (saved && typeof saved === 'object') {
      if (saved.installId !== installId || !Array.isArray(saved.days)) {
        dirty = true
      } else {
        const yesterday = today - 1
        for (const entry of saved.days) {
          if (
            !entry ||
            typeof entry !== 'object' ||
            !Number.isInteger(entry.day) ||
            entry.day < yesterday ||
            entry.day > today ||
            entry.day <= claimedDay ||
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
          const bucket: DailyUsageBucket = {
            agentStartsByKind: starts.counts,
            nativeChatMessages: sanitizePositiveInt(entry.nativeChatMessages) ?? 0,
            workspacesCreated: sanitizePositiveInt(entry.workspacesCreated) ?? 0,
            mobileSessionsOpened: sanitizePositiveInt(entry.mobileSessionsOpened) ?? 0,
            featureInteractions: features.counts
          }
          if (
            starts.dropped ||
            features.dropped ||
            SCALAR_WIRE_KEYS.some(([k]) => entry[k] !== undefined && bucket[k] === 0)
          ) {
            dirty = true
          }
          if (isNonEmptyBucket(bucket)) {
            buckets.set(entry.day, bucket)
          } else {
            dirty = true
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
  let bucket = buckets.get(today)
  if (!bucket) {
    bucket = {
      agentStartsByKind: {},
      nativeChatMessages: 0,
      workspacesCreated: 0,
      mobileSessionsOpened: 0,
      featureInteractions: {}
    }
    buckets.set(today, bucket)
  }
  if (apply(bucket)) {
    dirty = true
  }
  if (!isNonEmptyBucket(bucket)) {
    buckets.delete(today)
  }
}

export function recordUsageEvent(
  name: EventName,
  props: Readonly<Record<string, unknown>>,
  settings: GlobalSettings,
  installId: string,
  now = Date.now()
): void {
  mutateToday(settings, installId, now, (bucket) => {
    if (name === 'agent_started') {
      const rawKind = props.agent_kind
      if (typeof rawKind !== 'string' || !AGENT_KIND_SET.has(rawKind)) {
        return false
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rawKind is in AGENT_KIND_SET.
      return bumpMap(bucket.agentStartsByKind, rawKind as AgentKind)
    }
    if (
      name === 'native_chat_message_sent' ||
      name === 'workspace_created' ||
      name === 'mobile_session_opened'
    ) {
      const field = SCALAR_EVENT_FIELD[name]
      if (bucket[field] >= DAILY_USAGE_MAX_COUNT) {
        return false
      }
      bucket[field] += 1
      return true
    }
    return false
  })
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
  if (!store || store.isWritesFrozen?.()) {
    return
  }
  const telemetry = store.getSettings().telemetry
  if (telemetry?.usageDailyPending !== undefined) {
    try {
      store.updateSettings({ telemetry: { ...telemetry, usageDailyPending: undefined } })
    } catch (err) {
      console.warn('[telemetry] failed to clear pending daily usage', err)
    }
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
  if (Object.keys(b.featureInteractions).length > 0) {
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
  if (!installId || !isDailyUsageActive() || !ensureRestored(settings, installId, yesterday + 1)) {
    return null
  }
  const bucket = buckets.get(yesterday)
  if (!bucket) {
    return null
  }
  const payload = buildUsageDailyPayload(
    new Date(yesterday * DAY_MS).toISOString().slice(0, 10),
    bucket
  )
  return payload ? { day: yesterday, installId, payload } : null
}

export function prunePersistedUsageDailyThroughDay(
  telemetry: TelemetrySettings,
  claimedDay: number
): Partial<TelemetrySettings> {
  const saved = telemetry.usageDailyPending
  if (!saved) {
    return {}
  }
  if (saved.installId !== telemetry.installId || !Array.isArray(saved.days)) {
    return { usageDailyPending: undefined }
  }
  const remaining = saved.days.filter((entry) => entry.day > claimedDay)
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
  const days: PersistedBucket[] = []
  for (const [day, b] of [...buckets.entries()].sort(([a], [b]) => a - b)) {
    if (!isNonEmptyBucket(b)) {
      continue
    }
    const entry: PersistedBucket = { day }
    if (Object.keys(b.agentStartsByKind).length > 0) {
      entry.agentStartsByKind = { ...b.agentStartsByKind }
    }
    for (const [field] of SCALAR_WIRE_KEYS) {
      if (b[field] > 0) {
        entry[field] = b[field]
      }
    }
    if (Object.keys(b.featureInteractions).length > 0) {
      entry.featureInteractions = { ...b.featureInteractions }
    }
    days.push(entry)
  }
  return days.length > 0 ? { installId, days } : undefined
}

export function checkpointDailyUsage(
  store: UsageCheckpointStore | null,
  options?: { force?: boolean; now?: number }
): boolean {
  if (!store || !dirty || !isDailyUsageActive() || store.isWritesFrozen?.()) {
    return false
  }
  const now = options?.now ?? Date.now()
  const intervalReady =
    lastCheckpointAt === 0 ||
    now < lastCheckpointAt ||
    now - lastCheckpointAt >= CHECKPOINT_INTERVAL_MS
  if (!options?.force && !intervalReady) {
    return false
  }
  const settings = store.getSettings()
  const telemetry = settings.telemetry
  if (
    !telemetry ||
    !activeInstallId ||
    telemetry.installId !== activeInstallId ||
    resolveConsent(settings).effective !== 'enabled'
  ) {
    return false
  }
  pruneAndRotate(utcDayIndex(now), telemetry.usageDailyDay ?? -1)
  try {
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
