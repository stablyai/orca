import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { isPiCompatibleAgentType } from '#shared/agent-launch/catalog/pi-agent-kind'
import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusObservationOrigin } from '#shared/agent-status/contracts/agent-status-observation'
import {
  statusHarnessOf,
  type ParsedAgentStatusPayload
} from '#shared/agent-status/contracts/agent-status-types'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import { isAgentStatusHeldOpenByChildWork } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import type { ProgramStatusFacet } from '#shared/program-status/facet'
import { isOpenCodeAgent } from '#shared/program-status/opencode-program-status'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import { isClaudeApprovalHookRetired } from './claude-approval-hook-state'
import { CLAUDE_WAIT_HOOK_GRACE_MS, claudeWaitKeptByHook } from './claude-dialog-wait'
import type { ProgramDialog } from './facet-store'

// Long tool calls can be hook-silent; allow sustained disagreement before yielding to OSC 7501.
export const HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS = 2 * 60 * 1000

// Captured agy 1.5 runs woke the parent about 100 ms after its subagent's Stop; this leaves slack.
export const ANTIGRAVITY_PARENT_WAKE_GRACE_MS = 2000

/** Re-offered agy done reports, so one that arrived before its subagent's Stop is retried only once. */
type TerminalStatusEventIdentity = { paneKey: string }
const retriedAntigravityDones = new WeakSet<TerminalStatusEventIdentity>()

function isAntigravityHelperHeldDone(
  previous: EnrichedAgentHookEventPayload,
  payload: ParsedAgentStatusPayload
): boolean {
  return (
    payload.state === 'done' &&
    payload.sessionBoundary !== true &&
    previous.payload.agentType === 'antigravity' &&
    previous.payload.workingMode !== 'monitoring' &&
    isAgentStatusHeldOpenByChildWork(previous.payload)
  )
}

/** agy's done can beat its subagent's Stop hook (PTY vs HTTP), so a refused one is retried after the grace. */
export function antigravityRefusedDoneRetryMs(
  previous: EnrichedAgentHookEventPayload | undefined,
  payload: ParsedAgentStatusPayload,
  yieldEndsAt: number | undefined,
  event: TerminalStatusEventIdentity
): number | undefined {
  if (
    yieldEndsAt !== Infinity ||
    previous?.observation?.origin !== 'hook' ||
    !isAntigravityHelperHeldDone(previous, payload) ||
    retriedAntigravityDones.has(event)
  ) {
    return undefined
  }
  return ANTIGRAVITY_PARENT_WAKE_GRACE_MS
}

export function markAntigravityDoneRetried<T extends TerminalStatusEventIdentity>(event: T): T {
  retriedAntigravityDones.add(event)
  return event
}

/** OpenCode's OSC 7501 covers every session sharing its folder's tabs; its hook covers only the pane's own. */
export function isOpenCodeHookRow(
  row: Pick<EnrichedAgentHookEventPayload, 'observation' | 'payload'>
): boolean {
  return row.observation?.origin === 'hook' && isOpenCodeAgent(row.payload.agentType)
}

/** An open question or approval sends no hooks, so a live program's lease restating the hook row's state is the row's only liveness evidence. */
export function programStatusLeaseRenewsHookRow(
  previous: EnrichedAgentHookEventPayload,
  {
    payload,
    renewsProgramStatusLease
  }: { payload: ParsedAgentStatusPayload; renewsProgramStatusLease?: true }
): boolean {
  return (
    renewsProgramStatusLease === true &&
    previous.observation?.origin === 'hook' &&
    previous.restoredUnconfirmed !== true &&
    !isOpenCodeAgent(previous.payload.agentType) &&
    payload.agentType === previous.payload.agentType &&
    payload.state === previous.payload.state &&
    (payload.state === 'waiting' || payload.state === 'blocked')
  )
}

/** Pi-family extensions withhold agent_end while children run, so a held hook row is working and lists them without a done lead. */
function isPiHookRowHeldByChildren({ payload }: EnrichedAgentHookEventPayload): boolean {
  return (
    isPiCompatibleAgentType(payload.agentType) &&
    payload.state === 'working' &&
    (payload.subagents?.some((child) => child.state !== 'idle') ?? false)
  )
}

/** Claude only: elsewhere a block here is a sign-in the user started (Pi) or a token refresh (agy). */
function isClaudeIdleBoundary(payload: ParsedAgentStatusPayload): boolean {
  return (
    statusHarnessOf(payload) === 'claude' &&
    payload.state === 'done' &&
    payload.sessionBoundary === true
  )
}

function withoutFinishedTool(
  row: ParsedAgentStatusPayload,
  finishedInput: string | undefined
): ParsedAgentStatusPayload {
  if (!finishedInput) {
    return row
  }
  return {
    ...row,
    ...(row.toolInput === finishedInput ? { toolName: undefined, toolInput: undefined } : {}),
    ...(row.lastAssistantMessage?.includes(finishedInput)
      ? { lastAssistantMessage: undefined }
      : {})
  }
}

/** With approvals queued, Copilot's next one opens before the hook for the tool just approved lands. */
function isCopilotToolHookDuringBlock(
  previous: EnrichedAgentHookEventPayload,
  payload: ParsedAgentStatusPayload,
  hookEventName: string | undefined
): boolean {
  return (
    payload.agentType === 'copilot' &&
    previous.payload.agentType === 'copilot' &&
    payload.state === 'working' &&
    (previous.payload.state === 'blocked' || previous.payload.state === 'waiting') &&
    (hookEventName === 'PostToolUse' || hookEventName === 'PostToolUseFailure')
  )
}

/** Claude's approval or question dialog over a row its hooks still call working: this host goes without
 *  Orca's PermissionRequest hook, or a session's hook has yet to land. */
export function isClaudeWaitOverWorkingHook(
  previous: EnrichedAgentHookEventPayload | undefined,
  payload: ParsedAgentStatusPayload
): boolean {
  return (
    isClaudeApprovalHookRetired() &&
    previous?.observation?.origin === 'hook' &&
    statusHarnessOf(previous.payload) === 'claude' &&
    previous.payload.state === 'working' &&
    (payload.agentType === undefined ||
      (statusHarnessOf(payload) === 'claude' &&
        payload.agentType === previous.payload.agentType)) &&
    payload.state === 'waiting'
  )
}

/** A Copilot subagent's Stop is not the pane's while the program reports its own turn still open. */
function isCopilotSubagentStopDuringTurn(
  previous: EnrichedAgentHookEventPayload,
  { payload, hookEventName, toolAgentId }: AgentHookEventPayload,
  facet: ProgramStatusFacet | undefined
): boolean {
  const { agentType, state } = previous.payload
  return (
    toolAgentId !== undefined &&
    hookEventName === 'Stop' &&
    payload.agentType === 'copilot' &&
    agentType === 'copilot' &&
    (facet?.state === 'working'
      ? state === 'working'
      : facet?.state === 'blocked' && (state === 'blocked' || state === 'waiting'))
  )
}

/** Claude's dialog report can land before its SessionStart hook, and nothing repeats it for 10 minutes.
 *  A late process answer restates the row with its own payload, which says nothing about the block. */
function programBlockKeptByHook(
  previous: EnrichedAgentHookEventPayload,
  event: AgentHookEventPayload,
  facet: ProgramStatusFacet | undefined,
  claudeDialog: ProgramDialog | undefined
): ParsedAgentStatusPayload | undefined {
  const { payload, hookEventName } = event
  if (isCopilotSubagentStopDuringTurn(previous, event, facet)) {
    return previous.payload
  }
  if (
    facet?.state === 'blocked' &&
    isCopilotToolHookDuringBlock(previous, payload, hookEventName)
  ) {
    return withoutFinishedTool(previous.payload, payload.toolInput)
  }
  const claudeWait = claudeWaitKeptByHook(previous, event, claudeDialog)
  if (claudeWait) {
    return claudeWait
  }
  return (payload === previous.payload || isClaudeIdleBoundary(payload)) &&
    facet?.state === 'blocked' &&
    previous.observation?.origin === 'osc' &&
    previous.payload.state === 'blocked' &&
    previous.payload.agentType === payload.agentType
    ? { ...previous.payload, ...(payload.model ? { model: payload.model } : {}) }
    : undefined
}

/** Copilot ends a failed API call with no hook, and reports `error` only once its retries ran out. */
function isCopilotFailedTurn(
  previous: EnrichedAgentHookEventPayload,
  payload: ParsedAgentStatusPayload
): boolean {
  return (
    previous.payload.agentType === 'copilot' &&
    previous.payload.state === 'working' &&
    payload.state === 'done' &&
    payload.mainAgent?.outcome === 'failure'
  )
}

/** Hook precedence ends at this time; undefined means no yield, Infinity means silence cannot end it. */
export function programStatusHookYieldEndsAt(
  previous: EnrichedAgentHookEventPayload | undefined,
  payload: ParsedAgentStatusPayload,
  programWorkingSince?: number,
  antigravityHelpersIdleAt?: number,
  lapsesProgramStatusChildHold?: true,
  /** The dialog the program has open, unless a hook showed it is over. */
  openDialog?: ProgramDialog
): number | undefined {
  if (previous?.observation?.origin !== 'hook' || previous.providerSessionOnly === true) {
    return undefined
  }
  // OpenCode's OSC 7501 idle means every session rests, so only that can overrule a silent hook.
  if (
    isOpenCodeHookRow(previous) &&
    isOpenCodeAgent(payload.agentType) &&
    payload.state !== 'done'
  ) {
    return Infinity
  }
  const sameAgent =
    payload.agentType === undefined || payload.agentType === previous.payload.agentType
  // Different app IDs can be forks; only a completed hook agent lets a different program take over immediately.
  if (!sameAgent && previous.payload.state === 'done') {
    return undefined
  }
  if (sameAgent && isClaudeIdleBoundary(previous.payload) && payload.state === 'blocked') {
    return undefined
  }
  // agy reports no end for a backgrounded command that never exits, so its hold lapses after hook silence.
  if (
    payload.state === 'done' &&
    payload.sessionBoundary !== true &&
    previous.payload.agentType === 'antigravity' &&
    previous.payload.workingMode === 'monitoring' &&
    isAgentStatusHeldOpenByChildWork(previous.payload)
  ) {
    return previous.receivedAt + AGENT_STATUS_STALE_AFTER_MS
  }
  // When the last subagent ends after its parent's turn, agy's done is its only end signal.
  // A parent wake follows the run's latest hook, which may be a busy Stop after the subagent's.
  if (antigravityHelpersIdleAt !== undefined && isAntigravityHelperHeldDone(previous, payload)) {
    return (
      Math.max(antigravityHelpersIdleAt, previous.receivedAt) + ANTIGRAVITY_PARENT_WAKE_GRACE_MS
    )
  }
  if (sameAgent && isCopilotFailedTurn(previous, payload)) {
    return undefined
  }
  // A lapsed hold only means no child re-reported; a Pi roster still listing live children knows better.
  if (lapsesProgramStatusChildHold === true && sameAgent && isPiHookRowHeldByChildren(previous)) {
    return Infinity
  }
  // Hook and program child rosters cannot settle or reopen each other's turns.
  if (
    payload.state === previous.payload.state ||
    (previous.payload.state === 'done' && isAgentStatusHeldOpenByChildWork(payload)) ||
    (payload.state === 'done' &&
      payload.sessionBoundary !== true &&
      isAgentStatusHeldOpenByChildWork(previous.payload))
  ) {
    return Infinity
  }
  // A settled turn yields only to program work begun after it (a replayed done keeps its own time):
  // Codex re-reports the settled turn's working while a background terminal it started runs.
  if (
    previous.payload.state === 'done' &&
    (payload.state === 'waiting' || payload.state === 'working')
  ) {
    const doneAt = previous.evidenceObservedAt ?? previous.receivedAt
    if (programWorkingSince === undefined || programWorkingSince <= doneAt) {
      return Infinity
    }
    return payload.state === 'waiting'
      ? undefined
      : previous.receivedAt + HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS
  }
  // A question sends no hooks while open, so a `working` that began before it (e.g. re-sent by the
  // lease renewal) proves nothing; a working transition after it keeps the silence fallback.
  if (
    (previous.payload.state === 'waiting' || previous.payload.state === 'blocked') &&
    payload.state === 'working' &&
    programWorkingSince !== undefined &&
    programWorkingSince <= previous.receivedAt
  ) {
    return Infinity
  }
  // agy has no PermissionRequest hook, so OSC 7501 blocked:permission/question is its only wait signal while PreToolUse holds it working.
  // Copilot sends no hook when a queued approval's turn comes, and may report it just after the last tool's hook.
  if (
    (previous.payload.agentType === 'antigravity' || previous.payload.agentType === 'copilot') &&
    sameAgent &&
    previous.payload.state === 'working' &&
    payload.state === 'waiting'
  ) {
    return undefined
  }
  if (isClaudeWaitOverWorkingHook(previous, payload)) {
    return openDialog ? openDialog.report.observedAt + CLAUDE_WAIT_HOOK_GRACE_MS : Infinity
  }
  return previous.receivedAt + HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS
}

/** A kept block stays the program's, so its next report settles it; an unnamed event opens no turn. */
export function keepProgramBlock(
  previous: EnrichedAgentHookEventPayload | undefined,
  event: AgentHookEventPayload,
  origin: AgentStatusObservationOrigin,
  facet: ProgramStatusFacet | undefined,
  claudeDialog?: ProgramDialog
): { effectivePayload: AgentHookEventPayload; rowOrigin: AgentStatusObservationOrigin } {
  const payload =
    origin === 'hook' && previous && sameAgentStatusTerminalOwner(previous, event)
      ? programBlockKeptByHook(previous, event, facet, claudeDialog)
      : undefined
  if (!payload) {
    return { effectivePayload: event, rowOrigin: origin }
  }
  const effectivePayload = { ...event, hookEventName: undefined, payload }
  if (statusHarnessOf(payload) === 'claude' && payload.state === 'waiting') {
    // The hook's tool call and helper are not the ones waiting.
    delete effectivePayload.toolUseId
    delete effectivePayload.toolAgentId
    delete effectivePayload.toolAgentType
  }
  return { effectivePayload, rowOrigin: 'osc' }
}
