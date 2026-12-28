import { createHash } from 'node:crypto'
import type { EventName, EventProps } from '../../shared/telemetry/telemetry-event-classification'
import type { TelemetrySettings } from '../../shared/telemetry/telemetry-settings-types'
import {
  isWorkflowOutcomeEventName,
  isWorkflowOutcomeSampledInstallId,
  workflowOutcomeSlotFromProps
} from '../../shared/telemetry/schemas/telemetry-workflow-outcome-schemas'
import type { Store } from '../persistence/loading-store/store'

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
): 0 | typeof CHAT_ACCOUNT_SWITCH_SAMPLE_RATE | undefined {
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
// Caps `agent_hook_ran_long` at one event per install every two UTC days, seeded once from settings.
let agentHookRanLongDay: number | null | undefined
// Caps `claude_added_model_refused` at one a day, seeded once from settings.
let addedModelRefusedDay: number | undefined
// Caps `managed_agent_update` at one per agent, trigger and result a day, seeded once from settings.
let managedAgentUpdateDay: { day: number; seen: Set<string> } | undefined

function chatClient(props: unknown): ChatClient {
  return props !== null &&
    typeof props === 'object' &&
    'client' in props &&
    props.client === 'mobile'
    ? 'mobile'
    : 'desktop'
}

const utcDayNumber = (now: number): number => Math.floor(now / 86_400_000)

// Unread or distribution-only events: a tenth keeps every split readable.
const TENTH_SAMPLED_EVENTS: ReadonlySet<string> = new Set<EventName>([
  'profile_state_authority_selected',
  'wsl_usage_snapshot',
  'add_repo_nested_scan_result',
  'daemon_adopted',
  // Control group for the denied twin's rate; a tenth keeps rare folder classes readable.
  'daemon_pty_cwd_readable',
  'native_chat_reset_continue',
  'terminal_agent_wake_outcome',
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

const BOT_CAPS = { bot_agent_switch: 4, slack_question_card: 8, bot_workspace_cleanup_run: 4 }
export type BotOutcomeEvent = keyof typeof BOT_CAPS
const [botCounts, sessionResets] = [new Map<BotOutcomeEvent, number>(), new Set<() => void>()]
let sessionGeneration = 0
export const registerEventSamplingSessionReset = (fn: () => void) => void sessionResets.add(fn)
export const getEventSamplingSessionGeneration = () => sessionGeneration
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
function addedModelRefusedRate(saved: TelemetrySettings | undefined, now: number): 0 | 1 {
  addedModelRefusedDay ??= saved?.addedModelRefusedDay ?? -1
  const counted = addedModelRefusedDay >= utcDayNumber(now)
  return isHealthSampled(saved?.installId) && !counted ? 1 : 0
}

const managedAgentUpdateKey = (props: Readonly<Record<string, unknown>>): string =>
  `${String(props.agent ?? '')}:${String(props.trigger ?? '')}:${String(props.result ?? '')}`

function managedAgentUpdateRate(
  props: Readonly<Record<string, unknown>>,
  saved: TelemetrySettings | undefined,
  now: number
): 0 | 1 {
  if (!isHealthSampled(saved?.installId)) {
    return 0
  }
  const entry = saved?.managedAgentUpdateDay
  managedAgentUpdateDay ??= {
    day: typeof entry?.day === 'number' && Number.isFinite(entry.day) ? entry.day : -1,
    seen: new Set(Array.isArray(entry?.seen) ? entry.seen : [])
  }
  const day = utcDayNumber(now)
  return managedAgentUpdateDay.day > day ||
    (managedAgentUpdateDay.day === day &&
      managedAgentUpdateDay.seen.has(managedAgentUpdateKey(props)))
    ? 0
    : 1
}

/** The saved chat day seeds its cursor once per client per launch so restarts stay sampled. */
export function telemetryEventSampleRate(
  name: EventName,
  props: Readonly<Record<string, unknown>>,
  now: number,
  savedTelemetry: () => TelemetrySettings | undefined
): 0.1 | 0.01 | 0.001 | 0 | 1 {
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
    name === 'codex_server_started'
  ) {
    return 0.01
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
  if (name === 'claude_added_model_refused') {
    return addedModelRefusedRate(savedTelemetry(), now)
  }
  if (name === 'managed_agent_update') {
    return managedAgentUpdateRate(props, savedTelemetry(), now)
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
  if (name === 'agent_hook_unattributed') {
    unattributedHookReasonsSeen.add(stringProp(props, 'reason') ?? '')
    return
  }
  if (name === 'claude_added_model_refused') {
    addedModelRefusedDay = utcDayNumber(now)
    const { telemetry } = store.getSettings()
    try {
      if (telemetry) {
        store.updateSettings({
          telemetry: { ...telemetry, addedModelRefusedDay }
        })
      }
    } catch (err) {
      console.warn('[telemetry] failed to persist added model refusal day', err)
    }
    return
  }
  if (name === 'managed_agent_update') {
    const day = utcDayNumber(now)
    const seen = managedAgentUpdateDay?.day === day ? managedAgentUpdateDay.seen : new Set<string>()
    seen.add(managedAgentUpdateKey(props))
    managedAgentUpdateDay = { day, seen }
    const { telemetry } = store.getSettings()
    try {
      if (telemetry) {
        store.updateSettings({
          telemetry: { ...telemetry, managedAgentUpdateDay: { day, seen: [...seen] } }
        })
      }
    } catch (err) {
      console.warn('[telemetry] failed to persist managed agent update day', err)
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

export function resetEventSamplingForSession(): void {
  chatMessageSentDay.clear()
  agentHookRanLongDay = undefined
  addedModelRefusedDay = undefined
  managedAgentUpdateDay = undefined
  unattributedHookReasonsSeen.clear()
  workflowOutcomeSlotsSeen.clear()
  deletedChatsDiscardFailuresSeen.clear()
  botCounts.clear()
  sessionGeneration += 1
  sessionResets.forEach((fn) => fn())
}
