import { createHash } from 'node:crypto'
import type { EventName, EventProps } from '#shared/telemetry/telemetry-event-classification'
import {
  eventDeliveryRules,
  getEventDeliveryRule,
  isValidEventDeliveryRule,
  type EventDeliveryRule
} from '#shared/telemetry/telemetry-event-delivery-rules'
import type { TelemetrySettings } from '#shared/telemetry/telemetry-settings-types'
import { AGENT_KIND_VALUES } from '#shared/telemetry/schemas/telemetry-property-schemas'
import {
  isWorkflowOutcomeEventName,
  isWorkflowOutcomeSampledInstallId,
  workflowOutcomeSlotFromProps
} from '#shared/telemetry/schemas/telemetry-workflow-outcome-schemas'
import {
  isPullRequestSidebarSampledInstallId,
  PULL_REQUEST_SIDEBAR_SAMPLE_RATE
} from '#shared/telemetry/schemas/telemetry-pull-request-sidebar-event-schemas'
import type { Store } from '../persistence/loading-store/store'
import { isRoutineLegacyRetirementFiltered } from './routine-cleanup-filter'

export const HEALTH_SAMPLE_RATE = 0.05
const INSTALL_SAMPLE_BUCKETS = 10_000
const CHAT_ACCOUNT_SWITCH_SAMPLE_RATE = 0.1

function isInstallSampled(
  installId: string | null | undefined,
  cohort: string,
  rate: number
): boolean {
  if (!installId) {
    return false
  }
  const digest = createHash('sha256').update(`${cohort}:${installId}`).digest()
  return digest.readUInt32BE(0) % INSTALL_SAMPLE_BUCKETS < rate * INSTALL_SAMPLE_BUCKETS
}

/** Stable 5% per-install sample, salted with `health:` so it stays independent of other cohorts. */
export function isHealthSampled(installId: string | null | undefined): boolean {
  return isInstallSampled(installId, 'health', HEALTH_SAMPLE_RATE)
}

export function telemetryInstallSampleRate(
  name: EventName,
  props: Readonly<Record<string, unknown>>,
  installId: string
):
  | 0
  | typeof CHAT_ACCOUNT_SWITCH_SAMPLE_RATE
  | typeof PULL_REQUEST_SIDEBAR_SAMPLE_RATE
  | undefined {
  if (
    props?.surface === 'chat' &&
    (name === 'automatic_account_switch_attempt' ||
      name === 'automatic_account_switch_limit_reached' ||
      name === 'automatic_account_switch_continued')
  ) {
    return isInstallSampled(installId, 'chat-account-switch', CHAT_ACCOUNT_SWITCH_SAMPLE_RATE)
      ? CHAT_ACCOUNT_SWITCH_SAMPLE_RATE
      : 0
  }
  if (name === 'pull_request_page_opened' || name === 'pull_request_page_action') {
    return isPullRequestSidebarSampledInstallId(installId) ? PULL_REQUEST_SIDEBAR_SAMPLE_RATE : 0
  }
  return undefined
}

// Low-volume protected milestones: never sampled and exempt from the shared session ceiling.
const PROTECTED_MILESTONE_EVENTS: ReadonlySet<string> = new Set<EventName>([
  'first_agent_interaction',
  'meaningful_activity_day'
])

export function isProtectedMilestoneEvent(name: string): boolean {
  return PROTECTED_MILESTONE_EVENTS.has(name)
}

// First chat send per client each UTC day stays exact for adoption and active-day counts.
export type ChatClient = 'desktop' | 'mobile'
const chatMessageSentDay = new Map<ChatClient | 'switch', number>()
// First agent start per kind each UTC day stays exact for adoption and active-day counts.
const AGENT_KIND_SET: ReadonlySet<string> = new Set(AGENT_KIND_VALUES)
const agentStartedDay = new Map<string, string>()
let dedupeAgentStarted = true
let enforceDeliveryRules = true
let deliveryRulesOverride: Readonly<Partial<Record<EventName, EventDeliveryRule>>> | null = null
const singleDeliveryRunCache = new Map<string, { day: number; count: number }>()
// Caps `agent_hook_ran_long` at one event per install every two UTC days, seeded once from settings.
let agentHookRanLongDay: number | null | undefined
// The day each once-a-day count was last sent; settings hold it across restarts.
const dailyCountDays = new Map<string, number>()

function agentStartedKind(props: unknown): string | null {
  if (props === null || typeof props !== 'object' || !('agent_kind' in props)) {
    return null
  }
  return typeof props.agent_kind === 'string' && AGENT_KIND_SET.has(props.agent_kind)
    ? props.agent_kind
    : null
}

function chatClient(props: unknown): ChatClient {
  return props !== null &&
    typeof props === 'object' &&
    'client' in props &&
    props.client === 'mobile'
    ? 'mobile'
    : 'desktop'
}

const utcDayNumber = (now: number): number => Math.floor(now / 86_400_000)
const utcDayString = (now: number): string => new Date(now).toISOString().slice(0, 10)

// Unread or distribution-only events: a tenth keeps every split readable.
const TENTH_SAMPLED_EVENTS: ReadonlySet<string> = new Set<EventName>([
  'profile_state_authority_selected',
  'wsl_usage_snapshot',
  'add_repo_nested_scan_result',
  'daemon_adopted',
  // Control group for the denied twin's rate; a tenth keeps rare folder classes readable.
  'daemon_pty_cwd_readable',
  'native_chat_reset_continue',
  'automation_limit_run_ended',
  'terminal_agent_wake_outcome',
  'codex_account_restore',
  'wsl_hook_install',
  'codex_server_launched'
])
// The bridge and WSL 1 are retired on these counts, so an install with any of them always reports.
const WSL_RETIREMENT_COUNTS = [
  'bridge_projects',
  'bridge_projects_unknown_drive',
  'bridge_projects_missing_drive',
  'bridge_projects_windows_drive',
  'bridge_projects_distro_worktrees',
  'projects_wsl_windows_drive',
  'distros_wsl1',
  'gh_from_default_distro',
  'glab_from_default_distro',
  'floating_folder_in_distro'
] as const satisfies readonly (keyof EventProps<'wsl_usage_snapshot'>)[]
const NO_SAMPLE_RESETS: ReadonlySet<unknown> = new Set(['no_reset', 'reset_found'])

// Diagnostic repeats add nothing after the first per reason in a session.
const unattributedHookReasonsSeen = new Set<string>()
const workflowOutcomeSlotsSeen = new Set<number>()
const deletedChatsDiscardFailuresSeen = new Set<string>()

function deletedChatsDiscardFailureKey(props: Readonly<Record<string, unknown>>): string | null {
  if (props.failed !== true) {
    return null
  }
  const stage = typeof props.stage === 'string' ? props.stage : ''
  const reason = typeof props.failure_reason === 'string' ? props.failure_reason : ''
  return `${stage}:${reason}`
}

const BOT_CAPS = {
  opencode_account_removed_continued: 20,
  bot_agent_switch: 4,
  slack_question_card: 8,
  bot_workspace_cleanup_run: 4
}
export type BotOutcomeEvent = keyof typeof BOT_CAPS
const [botCounts, sessionResets] = [new Map<BotOutcomeEvent, number>(), new Set<() => void>()]
export const registerEventSamplingSessionReset = (fn: () => void) => void sessionResets.add(fn)
export const hasBotOutcomeSessionBudget = (n: BotOutcomeEvent) =>
  (botCounts.get(n) ?? 0) < BOT_CAPS[n]
const isBotOutcomeEvent = (n: EventName): n is BotOutcomeEvent => n in BOT_CAPS

function stringProp(props: unknown, key: 'fallback_reason' | 'reason'): string | undefined {
  if (props === null || typeof props !== 'object') {
    return undefined
  }
  const value =
    key === 'fallback_reason'
      ? 'fallback_reason' in props && props.fallback_reason
      : 'reason' in props && props.reason
  return typeof value === 'string' ? value : undefined
}

/** A day counts once; one before the last counted, after a clock change, does not count. */
function dailyCountRate(key: string, saved: TelemetrySettings | undefined, now: number): 0 | 1 {
  const savedDay =
    key === 'claude_added_model_refused'
      ? saved?.addedModelRefusedDay
      : saved?.managedAgentUpdateDays?.[key]
  const last = dailyCountDays.get(key) ?? savedDay ?? -1
  const counted = last >= utcDayNumber(now)
  return isHealthSampled(saved?.installId) && !counted ? 1 : 0
}

/** What a once-a-day count is capped by; null for any other event. */
function dailyCountKey(name: EventName, props: Readonly<Record<string, unknown>>): string | null {
  if (name === 'managed_agent_update') {
    return `${String(props.agent)}:${String(props.trigger)}:${String(props.result)}`
  }
  return name === 'claude_added_model_refused' ? name : null
}

function agentStartedSampleRate(
  props: Readonly<Record<string, unknown>>,
  now: number,
  savedTelemetry: () => TelemetrySettings | undefined
): 0 | 1 {
  const kind = dedupeAgentStarted ? agentStartedKind(props) : null
  if (!kind) {
    return 1
  }
  let day = agentStartedDay.get(kind)
  if (day === undefined) {
    const saved = savedTelemetry()?.agentStartedDays?.[kind]
    day = typeof saved === 'string' ? saved : ''
    agentStartedDay.set(kind, day)
  }
  return day === utcDayString(now) ? 0 : 1
}

function noteAgentStartedQueued(
  props: Readonly<Record<string, unknown>>,
  now: number,
  store: Store
): void {
  const kind = dedupeAgentStarted ? agentStartedKind(props) : null
  const day = utcDayString(now)
  if (!kind || agentStartedDay.get(kind) === day) {
    return
  }
  agentStartedDay.set(kind, day)
  const telemetry = store.getSettings().telemetry
  if (!telemetry) {
    return
  }
  const nextDays: Record<string, string> = { [kind]: day }
  for (const [k, v] of Object.entries(telemetry.agentStartedDays ?? {})) {
    if (AGENT_KIND_SET.has(k) && v === day) {
      nextDays[k] = v
    }
  }
  try {
    store.updateSettings({ telemetry: { ...telemetry, agentStartedDays: nextDays } })
  } catch (err) {
    console.warn('[telemetry] failed to persist agent start sampling day', err)
  }
}

export function resolveEventDeliveryRule(name: EventName): EventDeliveryRule | undefined {
  if (!enforceDeliveryRules) {
    return undefined
  }
  const rule = getEventDeliveryRule(name, deliveryRulesOverride ?? eventDeliveryRules)
  return isValidEventDeliveryRule(rule) ? rule : undefined
}

export function _setEventDeliveryRulesForTests(
  rules: Readonly<Partial<Record<EventName, EventDeliveryRule>>> | null
): void {
  deliveryRulesOverride = rules
}

function readSavedSingleCount(
  saved: TelemetrySettings | undefined,
  name: string,
  today: number
): number {
  const entry = saved?.eventDeliverySingleCounts?.[name]
  return entry &&
    typeof entry === 'object' &&
    entry.day === today &&
    Number.isInteger(entry.count) &&
    entry.count > 0
    ? entry.count
    : 0
}

function singleDeliverySampleRate(
  name: EventName,
  maxPerDay: number,
  now: number,
  savedTelemetry: () => TelemetrySettings | undefined
): 0 | 1 {
  const today = utcDayNumber(now)
  let entry = singleDeliveryRunCache.get(name)
  if (!entry || entry.day !== today) {
    entry = { day: today, count: readSavedSingleCount(savedTelemetry(), name, today) }
    singleDeliveryRunCache.set(name, entry)
  }
  return entry.count < maxPerDay ? 1 : 0
}

function noteSingleDeliveryQueued(name: EventName, now: number, store: Store): void {
  const today = utcDayNumber(now)
  const cached = singleDeliveryRunCache.get(name)
  let telemetry: TelemetrySettings | undefined
  try {
    telemetry = store.getSettings().telemetry
  } catch (err) {
    console.warn('[telemetry] failed to read event delivery count settings', err)
  }
  const baseCount =
    cached && cached.day === today ? cached.count : readSavedSingleCount(telemetry, name, today)
  const nextCount = baseCount + 1
  singleDeliveryRunCache.set(name, { day: today, count: nextCount })
  // Profile saving is already failing or frozen; keep the cap in memory without re-entering store writes.
  if (!telemetry || name === 'profile_save_stuck') {
    return
  }
  const nextCounts: Record<string, { day: number; count: number }> = {
    [name]: { day: today, count: nextCount }
  }
  for (const [k, v] of Object.entries(telemetry.eventDeliverySingleCounts ?? {})) {
    if (
      k !== name &&
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveEventDeliveryRule checks own-property membership in eventDeliveryRules.
      resolveEventDeliveryRule(k as EventName)?.mode === 'single' &&
      v &&
      typeof v === 'object' &&
      Number.isInteger(v.day) &&
      v.day === today &&
      Number.isInteger(v.count) &&
      v.count > 0
    ) {
      nextCounts[k] = { day: v.day, count: v.count }
    }
  }
  try {
    store.updateSettings({ telemetry: { ...telemetry, eventDeliverySingleCounts: nextCounts } })
  } catch (err) {
    console.warn('[telemetry] failed to persist event delivery count', err)
  }
}

/** The saved chat day seeds its cursor once per client per launch so restarts stay sampled. */
export function telemetryEventSampleRate(
  name: EventName,
  props: Readonly<Record<string, unknown>>,
  now: number,
  savedTelemetry: () => TelemetrySettings | undefined
): 0.1 | 0.05 | 0.01 | 0.001 | 0 | 1 {
  if (isRoutineLegacyRetirementFiltered(name, props)) {
    return 0
  }
  const deliveryRule = resolveEventDeliveryRule(name)
  if (deliveryRule?.mode === 'single') {
    const rate = singleDeliverySampleRate(name, deliveryRule.maxPerDay, now, savedTelemetry)
    return rate && name === 'claude_schedules_read' ? 0.01 : rate
  }
  if (name === 'agent_started') {
    return agentStartedSampleRate(props, now, savedTelemetry)
  }
  if (name === 'native_chat_message_sent') {
    const client = chatClient(props)
    let day = chatMessageSentDay.get(client)
    if (day === undefined) {
      day = savedTelemetry()?.chatMessageSentDays?.[client] ?? -1
      chatMessageSentDay.set(client, day)
    }
    return day === utcDayNumber(now) ? 0.1 : 1
  }
  if (
    name === 'agent_prompt_sent' ||
    name === 'native_chat_prompt_submitted' ||
    name === 'codex_server_started' ||
    name === 'claude_schedules_read'
  ) {
    return 0.01
  }
  if (name === 'mac_daemon_start') {
    return props.outcome === 'launchd' && props.runtime === 'node' ? 0.1 : 1
  }
  if (name === 'bot_item_restore_outcome') {
    return props.result === 'shown' ? HEALTH_SAMPLE_RATE : 1
  }
  if (name === 'daemon_audit_eligibility') {
    return 0.001
  }
  if (
    name === 'wsl_usage_snapshot' &&
    WSL_RETIREMENT_COUNTS.some(
      (key) => props[key] !== undefined && props[key] !== '0' && props[key] !== false
    )
  ) {
    return 1
  }
  if (TENTH_SAMPLED_EVENTS.has(name)) {
    return name === 'native_chat_reset_continue' && NO_SAMPLE_RESETS.has(props.result) ? 1 : 0.1
  }
  if (name === 'codex_trust_grant') {
    // A retry deferred to an earlier cached result or a pending backfill; real errors keep their own reasons.
    return stringProp(props, 'fallback_reason') === 'retry-cached' ? 0.01 : 1
  }
  if (name === 'agent_hook_unattributed') {
    return unattributedHookReasonsSeen.has(stringProp(props, 'reason') ?? '') ? 0 : 1
  }
  if (name === 'agent_hook_ran_long') {
    if (agentHookRanLongDay === undefined) {
      agentHookRanLongDay = savedTelemetry()?.agentHookRanLongDay ?? null
    }
    return agentHookRanLongDay !== null && utcDayNumber(now) - agentHookRanLongDay < 2 ? 0 : 1
  }
  if (isBotOutcomeEvent(name)) {
    return hasBotOutcomeSessionBudget(name) ? 1 : 0
  }
  if (isWorkflowOutcomeEventName(name)) {
    if (!isWorkflowOutcomeSampledInstallId(savedTelemetry()?.installId)) {
      return 0
    }
    const slot = workflowOutcomeSlotFromProps(name, props)
    return slot === null || workflowOutcomeSlotsSeen.has(slot) ? 0 : 1
  }
  const dailyKey = dailyCountKey(name, props)
  if (dailyKey !== null) {
    return dailyCountRate(dailyKey, savedTelemetry(), now)
  }
  if (name === 'deleted_chats_discard') {
    if (!isHealthSampled(savedTelemetry()?.installId)) {
      return 0
    }
    const failureKey = deletedChatsDiscardFailureKey(props)
    return failureKey !== null && deletedChatsDiscardFailuresSeen.has(failureKey) ? 0 : 1
  }
  return 1
}

/** Call only once the event is queued, so a dropped first send leaves the next one exact. */
export function noteTelemetryEventQueued(
  name: EventName,
  props: Readonly<Record<string, unknown>>,
  now: number,
  store: Store
): void {
  const deliveryRule = resolveEventDeliveryRule(name)
  if (deliveryRule?.mode === 'single') {
    noteSingleDeliveryQueued(name, now, store)
    return
  }
  if (name === 'agent_hook_unattributed') {
    unattributedHookReasonsSeen.add(stringProp(props, 'reason') ?? '')
    return
  }
  const dailyKey = dailyCountKey(name, props)
  if (dailyKey !== null) {
    const day = utcDayNumber(now)
    dailyCountDays.set(dailyKey, day)
    const { telemetry } = store.getSettings()
    try {
      if (telemetry) {
        store.updateSettings({
          telemetry: {
            ...telemetry,
            ...(name === 'claude_added_model_refused'
              ? { addedModelRefusedDay: day }
              : {
                  managedAgentUpdateDays: { ...telemetry.managedAgentUpdateDays, [dailyKey]: day }
                })
          }
        })
      }
    } catch (err) {
      console.warn('[telemetry] failed to persist daily count day', err)
    }
    return
  }
  if (name === 'agent_hook_ran_long') {
    const day = utcDayNumber(now)
    agentHookRanLongDay = day
    const telemetry = store.getSettings().telemetry
    if (!telemetry) {
      return
    }
    try {
      store.updateSettings({
        telemetry: { ...telemetry, agentHookRanLongDay: day }
      })
    } catch (err) {
      console.warn('[telemetry] failed to persist hook late sampling day', err)
    }
    return
  }
  if (isBotOutcomeEvent(name)) {
    botCounts.set(name, (botCounts.get(name) ?? 0) + 1)
    return
  }
  if (isWorkflowOutcomeEventName(name)) {
    const slot = workflowOutcomeSlotFromProps(name, props)
    if (slot !== null) {
      workflowOutcomeSlotsSeen.add(slot)
    }
    return
  }
  if (name === 'deleted_chats_discard') {
    const failureKey = deletedChatsDiscardFailureKey(props)
    if (failureKey !== null) {
      deletedChatsDiscardFailuresSeen.add(failureKey)
    }
    return
  }
  if (name === 'agent_started') {
    noteAgentStartedQueued(props, now, store)
    return
  }
  if (name !== 'native_chat_message_sent' && name !== 'native_chat_switch_outcome') {
    return
  }
  const client = name === 'native_chat_switch_outcome' ? 'switch' : chatClient(props)
  const day = utcDayNumber(now)
  if (chatMessageSentDay.get(client) === day) {
    return
  }
  chatMessageSentDay.set(client, day)
  const telemetry = store.getSettings().telemetry
  if (!telemetry) {
    return
  }
  try {
    store.updateSettings({
      telemetry: {
        ...telemetry,
        chatMessageSentDays: { ...telemetry.chatMessageSentDays, [client]: day }
      }
    })
  } catch (err) {
    console.warn('[telemetry] failed to persist chat sampling day', err)
  }
}

export function resetEventSamplingForSession(options?: {
  dedupeAgentStarted?: boolean
  enforceDeliveryRules?: boolean
}): void {
  chatMessageSentDay.clear()
  agentStartedDay.clear()
  singleDeliveryRunCache.clear()
  dedupeAgentStarted = options?.dedupeAgentStarted ?? true
  enforceDeliveryRules = options?.enforceDeliveryRules ?? true
  agentHookRanLongDay = undefined
  dailyCountDays.clear()
  unattributedHookReasonsSeen.clear()
  workflowOutcomeSlotsSeen.clear()
  deletedChatsDiscardFailuresSeen.clear()
  botCounts.clear()
  sessionResets.forEach((fn) => fn())
}
