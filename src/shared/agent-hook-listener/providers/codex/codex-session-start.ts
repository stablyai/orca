import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import {
  sameAgentStatusSessionOwner,
  sameAgentStatusTerminalOwner
} from '../../../agent-status/identity/agent-status-terminal-owner'
import type { AgentLeadStatusResolution } from '../../../agent-status/lifecycle/agent-lead-status-fold'
import { codexRosterToSnapshots, type CodexSubagentRoster } from './codex-subagent-roster'
import type { AgentHookEventPayload } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import {
  codexMainAgentStatusForPayload,
  reconcileRemoteCodexState,
  resolveCodexPaneStatus,
  seedCodexStateFromSnapshot,
  setCodexMainAgentTurnState,
  type CodexRemoteRosterAuthority
} from './codex-state'
import { isCutCodexTurn, withCutCodexTurn } from './codex-cut-turn'
import { retireCodexPaneTranscripts } from './codex-pane-transcript-retirement'
import { settleRetiredRolloutReads } from './codex-rollout-async-reads'

/** Only a definite root replacement excludes an execution host's previous turn facts. */
export function previousCodexTurnContext<T extends AgentHookEventPayload>(
  previous: T | undefined,
  event: AgentHookEventPayload
): T | undefined {
  return event.payload.agentType === 'codex' &&
    event.hookEventName === 'SessionStart' &&
    event.toolAgentId === undefined &&
    event.providerSessionOnly !== true &&
    (previous?.payload.agentType !== 'codex' || !sameAgentStatusSessionOwner(previous, event))
    ? undefined
    : previous
}

function clearCodexSessionState(state: HookListenerState, paneKey: string): void {
  state.codexAsyncQuestionsByPaneKey.delete(paneKey)
  retireCodexPaneTranscripts(state, paneKey)
  state.codexLeadStateByPaneKey.delete(paneKey)
}

function isCodexChildSessionStart(
  start: { sessionId?: string; agentId?: string },
  roster: CodexSubagentRoster | undefined,
  snapshot?: ParsedAgentStatusPayload
): boolean {
  return Boolean(
    start.agentId ||
    (start.sessionId &&
      (roster?.has(start.sessionId) ??
        snapshot?.subagents?.some((child) => child.id === start.sessionId)))
  )
}

export function applyCodexSessionStart(
  state: HookListenerState,
  paneKey: string,
  start: { sessionId?: string; source?: string; agentId?: string; model?: string }
): (AgentLeadStatusResolution & { updateLead: boolean; sessionBoundary?: true }) | null {
  const lead = state.codexLeadStateByPaneKey.get(paneKey)
  if (isCodexChildSessionStart(start, state.codexSubagentRosterByPaneKey.get(paneKey))) {
    return null
  }
  const idleSource =
    start.source === 'startup' ||
    start.source === 'resume' ||
    start.source === 'clear' ||
    start.source === 'fork'
  // Compaction and unknown starts restate existing work, never open a turn.
  if (start.source === 'compact' || (!idleSource && lead && lead.state !== 'done')) {
    const record =
      lead ??
      setCodexMainAgentTurnState(state, paneKey, {
        state: 'done',
        sessionId: start.sessionId,
        model: start.model,
        lastHookModel: start.model ?? null
      })
    const resolution = resolveCodexPaneStatus(state, paneKey, record)
    return {
      ...resolution,
      updateLead: false,
      ...(resolution.stateName === 'done' ? { sessionBoundary: true } : {})
    }
  }
  clearCodexSessionState(state, paneKey)
  setCodexMainAgentTurnState(state, paneKey, {
    state: 'done',
    sessionId: start.sessionId,
    model: start.model,
    lastHookModel: start.model ?? null
  })
  return { stateName: 'done', updateLead: true, sessionBoundary: true }
}

type PreviousCodexEvent = AgentHookEventPayload & { stateStartedAt?: number }

/** The accepted row can include a desktop-inferred end that the cached host never saw. */
function restoreSavedTurn(
  state: HookListenerState,
  paneKey: string,
  previous: PreviousCodexEvent,
  savedSessionId: string
): void {
  const oldLead = state.codexLeadStateByPaneKey.get(paneKey)
  state.codexLeadStateByPaneKey.delete(paneKey)
  seedCodexStateFromSnapshot(state, paneKey, previous.payload)
  const lead = state.codexLeadStateByPaneKey.get(paneKey)!
  setCodexMainAgentTurnState(state, paneKey, {
    ...lead,
    stateStartedAt:
      previous.payload.mainAgent?.stateStartedAt ??
      previous.stateStartedAt ??
      oldLead?.stateStartedAt,
    sessionId: savedSessionId,
    turnId: oldLead?.sessionId === savedSessionId ? oldLead.turnId : null
  })
}

function isChildOfPreviousRoot(
  state: HookListenerState,
  event: AgentHookEventPayload,
  previous: PreviousCodexEvent | undefined
): boolean {
  const start = { sessionId: event.providerSession?.id, agentId: event.toolAgentId }
  return previous?.payload.agentType === 'codex' && sameAgentStatusTerminalOwner(previous, event)
    ? isCodexChildSessionStart(
        start,
        state.codexSubagentRosterByPaneKey.get(event.paneKey),
        previous.payload
      )
    : isCodexChildSessionStart(start, undefined)
}

function withReconciledPayload(
  event: AgentHookEventPayload,
  unconfirmedRoot: boolean | undefined,
  payload: ParsedAgentStatusPayload
): AgentHookEventPayload {
  return { ...event, restoredUnconfirmed: unconfirmedRoot ? true : undefined, payload }
}

/** A start that only names a session: it proves no work of its own. */
function reconcileSessionOnlyStart(
  state: HookListenerState,
  event: AgentHookEventPayload,
  context: PreviousCodexEvent | undefined,
  unconfirmedRoot: boolean | undefined,
  remoteRosterAuthority: CodexRemoteRosterAuthority | undefined
): AgentHookEventPayload | null {
  const { paneKey, payload } = event
  if (context?.payload.agentType !== 'codex') {
    clearCodexSessionState(state, paneKey)
  } else {
    seedCodexStateFromSnapshot(state, paneKey, context.payload)
    const lead = state.codexLeadStateByPaneKey.get(paneKey)!
    setCodexMainAgentTurnState(state, paneKey, { ...lead, sessionId: context.providerSession?.id })
  }
  const normalizedIdle = payload.mainAgent?.state === 'done'
  const restatesSession =
    normalizedIdle && event.providerSession?.id === context?.providerSession?.id
  const start = applyCodexSessionStart(state, paneKey, {
    sessionId: event.providerSession?.id,
    agentId: event.toolAgentId,
    source: restatesSession ? 'compact' : payload.sessionBoundary ? 'startup' : undefined,
    model: payload.model
  })
  if (!start) {
    return null
  }
  const lead = state.codexLeadStateByPaneKey.get(paneKey)
  if (normalizedIdle || (event.isReplay === true && !payload.mainAgent)) {
    // Cached children describe their own work; an absent root is only session identity.
    const snapshot = normalizedIdle
      ? payload
      : {
          ...payload,
          state: start.stateName,
          sessionBoundary: start.sessionBoundary,
          mainAgent: codexMainAgentStatusForPayload(lead)
        }
    state.codexSubagentRosterByPaneKey.delete(paneKey)
    settleRetiredRolloutReads(paneKey)
    return withReconciledPayload(
      event,
      unconfirmedRoot,
      reconcileRemoteCodexState(
        state,
        paneKey,
        undefined,
        event.toolAgentId,
        snapshot,
        undefined,
        remoteRosterAuthority
      )
    )
  }
  return withReconciledPayload(
    event,
    unconfirmedRoot,
    normalizeAgentStatusPayload({
      ...(start.updateLead ? {} : context?.payload),
      state: start.stateName,
      workingMode: start.workingMode,
      agentType: 'codex',
      prompt: start.updateLead ? '' : (context?.payload.prompt ?? ''),
      model: lead?.model,
      sessionBoundary: start.sessionBoundary,
      mainAgent: codexMainAgentStatusForPayload(lead),
      subagents: codexRosterToSnapshots(state.codexSubagentRosterByPaneKey.get(paneKey))
    })!
  )
}

/** Correct session-only evidence before an older relay's working payload can seed the root. */
export function reconcileCodexStatusEvent(
  state: HookListenerState,
  event: AgentHookEventPayload,
  previous: PreviousCodexEvent | undefined,
  remoteRosterAuthority?: CodexRemoteRosterAuthority
): AgentHookEventPayload | null {
  if (event.payload.agentType !== 'codex' || (!event.hookEventName && !event.payload.mainAgent)) {
    return event
  }
  const sessionStart = event.hookEventName === 'SessionStart'
  const replayedStart = sessionStart && event.isReplay === true
  // Codex reports idle by OSC 7501 at startup; its SessionStart waits for the first turn.
  const localIdleBoundary =
    (sessionStart || !event.hookEventName) &&
    !event.connectionId &&
    event.payload.sessionBoundary === true &&
    event.payload.state === 'done' &&
    event.toolAgentId === undefined
  const savedSessionId = previous?.providerSession?.id
  const continuesPrevious =
    (sessionStart || localIdleBoundary) &&
    previous?.payload.agentType === 'codex' &&
    savedSessionId !== undefined &&
    savedSessionId === event.providerSession?.id &&
    sameAgentStatusTerminalOwner(previous, event)
  if (
    sessionStart &&
    continuesPrevious &&
    // A local resume must not replace a saved completion with an idle boundary.
    ((replayedStart && event.connectionId) ||
      (localIdleBoundary &&
        previous.payload.state === 'done' &&
        previous.payload.sessionBoundary !== true &&
        previous.providerSessionOnly !== true))
  ) {
    restoreSavedTurn(state, event.paneKey, previous, savedSessionId)
    // A live start still names the pane's new process; turn continuity keeps the saved verdict.
    return replayedStart ? previous : event
  }
  if (localIdleBoundary && continuesPrevious && isCutCodexTurn(previous)) {
    clearCodexSessionState(state, event.paneKey)
    return withCutCodexTurn(state, event, previous.payload)
  }
  if (!event.connectionId && event.hookEventName) {
    return event
  }
  let context = previous
  if (sessionStart && (replayedStart || !event.hasExplicitPrompt)) {
    // Classify children before releasing the previous root's roster.
    if (isChildOfPreviousRoot(state, event, previous)) {
      return null
    }
    if (
      replayedStart ||
      previous?.payload.agentType !== 'codex' ||
      !sameAgentStatusSessionOwner(previous, event)
    ) {
      clearCodexSessionState(state, event.paneKey)
      context = undefined
    }
  }
  const unconfirmedRoot =
    replayedStart ||
    (context?.restoredUnconfirmed && (sessionStart || event.toolAgentId !== undefined))
  const namesSessionOnly = event.isReplay ? !event.payload.mainAgent : !event.hasExplicitPrompt
  if (sessionStart && namesSessionOnly) {
    return reconcileSessionOnlyStart(state, event, context, unconfirmedRoot, remoteRosterAuthority)
  }
  const replacesRoot =
    sessionStart &&
    event.hasExplicitPrompt &&
    !event.isReplay &&
    event.providerSession?.id !== context?.providerSession?.id
  if (replacesRoot) {
    clearCodexSessionState(state, event.paneKey)
    setCodexMainAgentTurnState(state, event.paneKey, {
      state: 'working',
      sessionId: event.providerSession?.id,
      model: event.payload.model,
      lastHookModel: event.payload.model ?? null
    })
  }
  const promptedStartEvent = event.isReplay ? undefined : 'UserPromptSubmit'
  return withReconciledPayload(
    event,
    unconfirmedRoot,
    reconcileRemoteCodexState(
      state,
      event.paneKey,
      sessionStart ? promptedStartEvent : event.hookEventName,
      event.toolAgentId,
      event.payload,
      replacesRoot ? undefined : context?.payload,
      remoteRosterAuthority
    )
  )
}
