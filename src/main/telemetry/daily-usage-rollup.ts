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
  type DailyUsageSummaryCounter,
  type UsageDailyProps
} from '#shared/telemetry/schemas/telemetry-usage-daily-event-schema'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'
import type { EventName } from '#shared/telemetry/telemetry-event-classification'
import type { TelemetrySettings } from '#shared/telemetry/telemetry-settings-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { Store } from '../persistence/loading-store/store'
import { isDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { isBeforeSharingResumed, resolveConsent } from './consent'
import { resolveEventDeliveryRule } from './event-sampling'
import { validate } from './validator'

const DAY_MS = 86_400_000
const CHECKPOINT_INTERVAL_MS = 5 * 60_000

type ScalarField = 'nativeChatMessages' | 'workspacesCreated' | 'mobileSessionsOpened'

const SCALAR_FIELDS: readonly [EventName, ScalarField, DailyUsageSummaryCounter][] = [
  ['native_chat_message_sent', 'nativeChatMessages', 'native_chat_messages'],
  ['workspace_created', 'workspacesCreated', 'workspaces_created'],
  ['mobile_session_opened', 'mobileSessionsOpened', 'mobile_sessions_opened']
]
const SCALAR_EVENT_FIELD = new Map(SCALAR_FIELDS.map(([event, field]) => [event, field]))
const COUNTER_TO_SCALAR_FIELD: Record<DailyUsageSummaryCounter, ScalarField> = {
  native_chat_messages: 'nativeChatMessages',
  workspaces_created: 'workspacesCreated',
  mobile_sessions_opened: 'mobileSessionsOpened'
}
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
let pendingClaimDay: number | null = null
let onDirtyListener: (() => void) | null = null
const buckets = new Map<number, DailyUsageBucket>()

export function resetDailyUsageSession(): void {
  activeInstallId = lastPrunedToday = lastPrunedClaimedDay = pendingClaimDay = null
  restored = dirty = false
  lastCheckpointAt = 0
  buckets.clear()
}

export const setDailyUsageDirtyListener = (listener: (() => void) | null): void => {
  onDirtyListener = listener
}

export const hasDirtyDailyUsage = (): boolean => dirty && isDailyUsageActive()

export const nextDailyUsageCheckpointDelayMs = (now = Date.now(), retry = false): number =>
  lastCheckpointAt === 0 || now < lastCheckpointAt
    ? CHECKPOINT_INTERVAL_MS
    : Math.max(0, CHECKPOINT_INTERVAL_MS - (now - lastCheckpointAt)) ||
      (retry ? CHECKPOINT_INTERVAL_MS : 0)

export const setDailyUsageClaimInFlight = (day: number | null): void => {
  pendingClaimDay = day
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
  if (raw === undefined || !isPlainRecord(raw)) {
    return { counts, dropped: raw !== undefined, hasEntries: false }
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

const createEmptyBucket = (
  agentStartsByKind: Partial<Record<AgentKind, number>> = {},
  featureInteractions: Partial<Record<FeatureInteractionId, number>> = {}
): DailyUsageBucket => ({
  agentStartsByKind,
  nativeChatMessages: 0,
  workspacesCreated: 0,
  mobileSessionsOpened: 0,
  featureInteractions
})

const effectiveClaimedDay = (claimedDay: number): number =>
  pendingClaimDay !== null && claimedDay === pendingClaimDay ? claimedDay - 1 : claimedDay

function pruneAndRotate(today: number, rawClaimedDay: number): void {
  const claimedDay = effectiveClaimedDay(rawClaimedDay)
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
  const rawClaimedDay = telemetry.usageDailyDay ?? -1
  const claimedDay = effectiveClaimedDay(rawClaimedDay)
  if (!restored) {
    restored = true
    lastPrunedToday = lastPrunedClaimedDay = null
    const saved = telemetry.usageDailyPending
    if (saved && typeof saved === 'object') {
      if (saved.installId !== installId || !Array.isArray(saved.days)) {
        dirty = true
      } else {
        for (const entry of saved.days) {
          if (
            !isPlainRecord(entry) ||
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
          const bucket = createEmptyBucket(starts.counts, features.counts)
          let hasData = starts.hasEntries || features.hasEntries
          let dropped = starts.dropped || features.dropped
          for (const [, k] of SCALAR_FIELDS) {
            const value = sanitizePositiveInt(entry[k])
            if (value !== null) {
              bucket[k] = value
              hasData = true
            } else if (entry[k] !== undefined) {
              dropped = true
            }
          }
          dirty ||= !hasData || dropped
          if (hasData) {
            buckets.set(entry.day, bucket)
          }
        }
      }
    }
  }
  pruneAndRotate(today, rawClaimedDay)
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
): boolean {
  const today = utcDayIndex(now)
  if (
    !isDailyUsageActive() ||
    !ensureRestored(settings, installId, today) ||
    today <= (settings.telemetry?.usageDailyDay ?? -1)
  ) {
    return false
  }
  const existing = buckets.get(today)
  const bucket = existing ?? createEmptyBucket()
  if (apply(bucket)) {
    if (!existing) {
      buckets.set(today, bucket)
    }
    dirty = true
    onDirtyListener?.()
    return true
  }
  return false
}

export function recordDailyUsageCounter(
  counter: DailyUsageSummaryCounter,
  settings: GlobalSettings,
  installId: string,
  now = Date.now()
): boolean {
  const field = COUNTER_TO_SCALAR_FIELD[counter]
  return mutateToday(settings, installId, now, (b) =>
    b[field] < DAILY_USAGE_MAX_COUNT ? Boolean(++b[field]) : false
  )
}

export function tryRecordDailyRuleEvent<N extends EventName>(
  name: N,
  props: unknown,
  store: Pick<Store, 'getSettings'>,
  installId: string,
  now = Date.now()
): 'tracked' | 'dropped' | null {
  const rule = resolveEventDeliveryRule(name)
  if (rule?.mode !== 'daily') {
    return null
  }
  const settings = store.getSettings()
  if (resolveConsent(settings).effective !== 'enabled') {
    return 'dropped'
  }
  return validate(name, props).ok && recordDailyUsageCounter(rule.counter, settings, installId, now)
    ? 'tracked'
    : 'dropped'
}

export function recordUsageEvent(
  name: EventName,
  props: Readonly<Record<string, unknown>>,
  settings: GlobalSettings,
  installId: string,
  now = Date.now()
): void {
  if (name === 'agent_started') {
    const kind = props.agent_kind
    if (typeof kind === 'string' && AGENT_KIND_SET.has(kind)) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: kind is in AGENT_KIND_SET.
      mutateToday(settings, installId, now, (b) => bumpMap(b.agentStartsByKind, kind as AgentKind))
    }
    return
  }
  const field = SCALAR_EVENT_FIELD.get(name)
  if (field) {
    mutateToday(settings, installId, now, (b) =>
      b[field] < DAILY_USAGE_MAX_COUNT ? Boolean(++b[field]) : false
    )
  }
}

const isFeatureInteractionId = (id: string): id is FeatureInteractionId =>
  FEATURE_INTERACTION_SET.has(id)

export function recordFeatureInteractionUsage(
  id: string,
  settings: GlobalSettings,
  installId: string,
  now = Date.now()
): void {
  if (isFeatureInteractionId(id)) {
    mutateToday(settings, installId, now, (b) => bumpMap(b.featureInteractions, id))
  }
}

export function clearPendingDailyUsage(store?: UsageCheckpointStore | null): void {
  buckets.clear()
  dirty = false
  restored = true
  lastPrunedToday = lastPrunedClaimedDay = pendingClaimDay = null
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
  for (const [, field, wireKey] of SCALAR_FIELDS) {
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

export function readYesterdayUsageDaily(settings: GlobalSettings, yesterday: number) {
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
  const days =
    isPlainRecord(saved) && saved.installId === telemetry.installId && Array.isArray(saved.days)
      ? saved.days.filter((e) => isPlainRecord(e) && Number.isInteger(e.day) && e.day > claimedDay)
      : []
  return {
    usageDailyPending: days.length > 0 ? { installId: telemetry.installId, days } : undefined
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
      const entry: PersistedBucket = {
        day,
        ...(hasEntries(b.agentStartsByKind)
          ? { agentStartsByKind: { ...b.agentStartsByKind } }
          : {}),
        ...(hasEntries(b.featureInteractions)
          ? { featureInteractions: { ...b.featureInteractions } }
          : {})
      }
      for (const [, f] of SCALAR_FIELDS) {
        if (b[f] > 0) {
          entry[f] = b[f]
        }
      }
      return entry
    })
  return days.length > 0 ? { installId, days } : undefined
}

export const canReplayHeldUsageDaily = (
  settings: GlobalSettings,
  distinctId: string | undefined,
  expectedInstallId: string | undefined,
  usageDay: unknown
): boolean =>
  typeof distinctId === 'string' &&
  isDesktopProfileTelemetryOwner() &&
  settings.telemetry?.installId === distinctId &&
  expectedInstallId === distinctId &&
  (typeof usageDay !== 'string' || !isBeforeSharingResumed(settings.telemetry, usageDay))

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
      nextDailyUsageCheckpointDelayMs(now) > 0 &&
      now >= lastCheckpointAt)
  ) {
    return false
  }
  try {
    const settings = store.isWritesFrozen?.() ? null : store.getSettings()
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
