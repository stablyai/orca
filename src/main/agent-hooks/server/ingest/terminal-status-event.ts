import { agentSubagentsEqual } from '#shared/agent-status/contracts/agent-status-subagent-snapshot'
import {
  statusHarnessOf,
  type ParsedAgentStatusPayload
} from '#shared/agent-status/contracts/agent-status-types'
import { isAgentStatusHeldOpenByChildWork } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import { terminalStatusPayloadMatchesHook } from '#shared/agent-status/lifecycle/agent-terminal-status-equivalence'
import { carryPassiveWaitReason } from '#shared/agent-status/lifecycle/passive-wait-carry'
import { isClaudeApprovalHookRetired } from '../program-status/claude-approval-hook-state'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

export type TerminalStatusEvent = {
  ptyId?: string
  paneKey: string
  tabId?: string
  worktreeId?: string
  connectionId?: string | null
  terminalHandle?: string
  payload: ParsedAgentStatusPayload
  /** `process`: derived from the pane's foreground process rather than parsed from its bytes. */
  origin?: 'process'
  /** Drop this write when a hook has reported the pane since then (the hook owns that command). */
  yieldsToHookSince?: number
  /** Projected from OSC 7501: yields to the pane's hook row (programStatusHookYieldEndsAt). */
  fromProgramStatus?: true
  /** The program left no records: a row only OSC wrote is removed instead. */
  removesProgramStatusRow?: true
  /** Projected at a program end, or written before a finish mark in its chunk: not a running program's report. */
  fromEndedProgram?: true
  /** A repeat that renews a live program row's freshness; the window must see it too. */
  renewsProgramStatusLease?: true
  /** The lease tick settled a child hold no child refreshed; see programStatusHookYieldEndsAt. */
  lapsesProgramStatusChildHold?: true
}

/** An event settled on its pane, with the row it would change. */
export type TerminalReport = {
  event: TerminalStatusEvent
  payload: ParsedAgentStatusPayload
  paneKey: string
  tabId: string | undefined
  connectionId: string | null
  worktreeId: string | undefined
  terminalHandle: string | undefined
  /** A foreground process at work proves a new run, like a hook turn boundary. */
  newRun: boolean
  previous: EnrichedAgentHookEventPayload | undefined
  /** The row subscribers last saw, when `previous` isn't it. */
  mutationBefore: EnrichedAgentHookEventPayload | undefined
  /** `previous` was an ended agent's: it is `mutationBefore`, and nothing of it carries over. */
  replacesEndedAgent: boolean
}

/** A running program's own report names its root at work or at rest; a done/error result alone
 *  may be the ended program's kept record. */
export function speaksForRunningProgram(event: TerminalStatusEvent): boolean {
  return (
    event.fromProgramStatus === true &&
    event.removesProgramStatusRow !== true &&
    event.fromEndedProgram !== true &&
    event.renewsProgramStatusLease !== true &&
    event.lapsesProgramStatusChildHold !== true &&
    ((event.payload.mainAgent?.state ?? 'done') !== 'done' ||
      event.payload.sessionBoundary === true)
  )
}

/** The row a terminal report writes; `previous` is absent when it replaces an ended agent's. */
export function payloadForRow(
  { fromProgramStatus, payload }: TerminalStatusEvent,
  recorded: EnrichedAgentHookEventPayload | undefined,
  previous: EnrichedAgentHookEventPayload | undefined
): ParsedAgentStatusPayload {
  if (fromProgramStatus !== true) {
    return payload
  }
  // OSC 7501 names OpenCode 2 `opencode`; the row its hook or launch named keeps the generation.
  if (payload.agentType === 'opencode' && recorded?.payload.agentType === 'opencode2') {
    return { ...payload, agentType: 'opencode2' }
  }
  // Copilot's reports name no prompt or tool, so a row they take over mid-turn keeps the hooks'.
  if (
    payload.agentType === 'copilot' &&
    previous?.payload.agentType === 'copilot' &&
    previous.payload.state !== 'done'
  ) {
    const { prompt, toolName, toolInput } = previous.payload
    // A waiting row's tool may be the one just approved; Escape's idle report ends the turn's tool.
    return payload.state === 'waiting' || payload.sessionBoundary === true
      ? { ...payload, prompt }
      : { ...payload, prompt, toolName, toolInput }
  }
  // Claude's OSC 7501 reports `claude`; a live custom Claude row keeps its own agentType and harness.
  const effectivePayload =
    payload.agentType === 'claude' &&
    previous?.providerSessionOnly !== true &&
    previous?.payload.harness === 'claude'
      ? { ...payload, agentType: previous.payload.agentType, harness: previous.payload.harness }
      : payload
  // Claude's reports name no prompt, model or reply either; its hooks list its helpers in more detail.
  if (
    isClaudeApprovalHookRetired() &&
    statusHarnessOf(effectivePayload) === 'claude' &&
    previous !== undefined &&
    previous.payload.agentType === effectivePayload.agentType &&
    previous.payload.state !== 'done'
  ) {
    const { prompt, model, lastAssistantMessage, lastAssistantMessageIsToolOutput, subagents } =
      previous.payload
    return {
      ...effectivePayload,
      prompt,
      ...(model ? { model } : {}),
      ...(effectivePayload.state === 'waiting'
        ? {
            ...(lastAssistantMessage
              ? { lastAssistantMessage, lastAssistantMessageIsToolOutput }
              : {}),
            ...(previous.observation?.origin === 'hook' && subagents ? { subagents } : {})
          }
        : {})
    }
  }
  return effectivePayload
}

/** OpenCode 1 run loads hooks in-process; a hook during the command owns its status. */
export function hookOwnsCommand({ event, previous }: TerminalReport): boolean {
  return (
    event.yieldsToHookSince !== undefined &&
    previous?.observation?.origin === 'hook' &&
    previous.receivedAt >= event.yieldsToHookSince
  )
}

/** OSC 7501 uses the hook precedence; other terminal reports cannot settle child-held work. */
export function claudeChildWorkHoldsRow({ event, payload, previous }: TerminalReport): boolean {
  return (
    event.fromProgramStatus !== true &&
    previous !== undefined &&
    statusHarnessOf(previous.payload) === 'claude' &&
    statusHarnessOf(payload) === 'claude' &&
    isAgentStatusHeldOpenByChildWork(previous.payload) &&
    previous.payload.subagents?.some((subagent) => subagent.state === 'working') === true
  )
}

/** The row as it stands, when the report only repeats it. */
export function repeatedRow(
  report: TerminalReport,
  /** When the row's turn completed, as last noted for the pane. */
  turnCompletedAt: number | undefined
): EnrichedAgentHookEventPayload | undefined {
  const { event, payload, previous, connectionId, tabId, worktreeId, terminalHandle } = report
  const preserveActiveTurnStamp =
    previous?.payload.turnCompletedAt !== undefined &&
    previous.payload.turnCompletedAt === turnCompletedAt
  return !previous?.restoredUnconfirmed &&
    previous?.connectionId === connectionId &&
    previous.tabId === tabId &&
    previous.worktreeId === worktreeId &&
    // A terminal handle joins row identity; acquiring or replacing it requires publication.
    previous.terminalHandle === (terminalHandle ?? previous.terminalHandle) &&
    terminalStatusPayloadMatchesHook(previous.payload, payload, preserveActiveTurnStamp) &&
    // OSC 7501 child-only changes still require publication; absent children means none remain.
    (event.fromProgramStatus !== true ||
      agentSubagentsEqual(previous.payload.subagents, payload.subagents))
    ? previous
    : undefined
}

/** What the row keeps that no terminal report carries: its provider session, main agent, input box reading and wait. */
export function preservedRowIdentity(
  { payload, previous, newRun }: TerminalReport,
  /** The event lifted a restarted agent's fence, so the row's wait is not its own. */
  restarted: boolean
): {
  providerSession: EnrichedAgentHookEventPayload['providerSession']
  payload: ParsedAgentStatusPayload
} {
  // Terminal status carries no provider session; retain eligible cached identity without treating unknown as a mismatch (#10630).
  const claimedAgentType =
    payload.agentType && payload.agentType !== 'unknown' ? payload.agentType : undefined
  const sameAgent =
    claimedAgentType === undefined || claimedAgentType === previous?.payload.agentType
  // A live agent's turn after `done` keeps its session (OSC 7501 reports hookless slash commands); a new run or an exited agent's resume-only row does not. Launch seeds are not completed turns.
  const providerSession =
    previous?.providerSession &&
    sameAgent &&
    (previous.payload.state !== 'done' ||
      payload.state === 'done' ||
      previous.observation?.origin === 'launch' ||
      (!newRun && previous.providerSessionOnly !== true))
      ? previous.providerSession
      : undefined
  // Without a new main-agent fact, preserve it only while the row's state and agent still match.
  const mainAgent =
    payload.mainAgent ??
    (previous?.payload.mainAgent && previous.payload.state === payload.state && sameAgent
      ? previous.payload.mainAgent
      : undefined)
  // Pi reports its input box only when it changes, so losing the reading here would lose it for good.
  const composerDraft = sameAgent && !newRun ? previous?.payload.composerDraft : undefined
  const passiveWaitReason =
    previous && !newRun && !restarted
      ? carryPassiveWaitReason(
          { ...previous.payload, restoredUnconfirmed: previous.restoredUnconfirmed },
          payload
        )
      : undefined
  return {
    providerSession,
    payload: {
      ...payload,
      ...(mainAgent ? { mainAgent } : {}),
      ...(composerDraft === undefined ? {} : { composerDraft }),
      ...(passiveWaitReason ? { passiveWaitReason } : {})
    }
  }
}
