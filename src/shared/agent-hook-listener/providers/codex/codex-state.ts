import type { AgentMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import type { ParsedAgentStatusPayload } from '../../../agent-status/contracts/agent-status-types'
import { isAskUserQuestionTool } from '../../../agent-status/lifecycle/agent-question-answered-intent'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../../native-chat/input/questions/codex-async-question-input'
import {
  continueMainAgentStatus,
  foldAgentLeadStatus,
  mainAgentTurnInterrupted,
  type AgentLeadStatusResolution
} from '../../../agent-status/lifecycle/agent-lead-status-fold'
import {
  codexRosterChildWorkLiveness,
  codexRosterToSnapshots,
  finishCodexSubagent,
  seedCodexSubagentRoster,
  type CodexSubagentRoster
} from './codex-subagent-roster'
import {
  createCodexSubagentTranscriptState,
  hasTrackedCodexTranscriptSubagents,
  type CodexSubagentTranscriptState
} from './codex-subagent-transcript'
import type { HookListenerState } from '../../listener-state'
import { parentReadDeferred } from './codex-rollout-prefetch-scope'
import type { CodexLeadTurnState } from '../../main-agent-turn-state'

export function getOrCreateCodexSubagentRoster(
  state: HookListenerState,
  paneKey: string
): CodexSubagentRoster {
  let roster = state.codexSubagentRosterByPaneKey.get(paneKey)
  if (!roster) {
    roster = new Map()
    state.codexSubagentRosterByPaneKey.set(paneKey, roster)
  }
  return roster
}

export function getOrCreateCodexSubagentTranscriptState(
  state: HookListenerState,
  paneKey: string
): CodexSubagentTranscriptState {
  let transcriptState = state.codexSubagentTranscriptByPaneKey.get(paneKey)
  if (!transcriptState) {
    transcriptState = createCodexSubagentTranscriptState()
    state.codexSubagentTranscriptByPaneKey.set(paneKey, transcriptState)
  }
  return transcriptState
}

export function hasCodexTranscriptSubagents(state: HookListenerState, paneKey: string): boolean {
  return hasTrackedCodexTranscriptSubagents(state.codexSubagentTranscriptByPaneKey.get(paneKey))
}

/**
 * Whether a replayed hook left rollout work only the transcript poll can do: a child whose path is
 * unresolved, or a parent read the replay scope gave up on. A stale root-only row would otherwise
 * poll a dead rollout forever.
 */
export function codexReplayLeftTranscriptWork(state: HookListenerState, paneKey: string): boolean {
  const subagents = state.codexSubagentTranscriptByPaneKey.get(paneKey)?.subagents.values()
  return parentReadDeferred() || [...(subagents ?? [])].some((child) => !child.filePath)
}

/** The only writer of the root record; the root's clock keeps continuity across same-state writes. */
export function setCodexMainAgentTurnState(
  state: HookListenerState,
  paneKey: string,
  next: Omit<CodexLeadTurnState, 'stateStartedAt' | 'turnId' | 'lastHookModel'> & {
    stateStartedAt?: number
    /** Omitted keeps the current turn; null starts a turn Codex sent no id for. */
    turnId?: string | null
    /** Omitted keeps the last observed hook model; null clears it on a new session. */
    lastHookModel?: string | null
  },
  now = Date.now()
): CodexLeadTurnState {
  const previous = state.codexLeadStateByPaneKey.get(paneKey)
  const continued = continueMainAgentStatus(previous, next, now)
  const turnId = next.turnId === null ? undefined : (next.turnId ?? previous?.turnId)
  const lastHookModel =
    next.lastHookModel === null ? undefined : (next.lastHookModel ?? previous?.lastHookModel)
  const sessionId = next.sessionId ?? previous?.sessionId
  const record: CodexLeadTurnState = {
    state: next.state,
    ...(continued.outcome ? { outcome: continued.outcome } : {}),
    ...(next.state === 'done' && continued.outcome === 'failure' && next.failure
      ? { failure: next.failure }
      : {}),
    stateStartedAt: continued.stateStartedAt,
    model: next.model,
    ...(lastHookModel ? { lastHookModel } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(turnId ? { turnId } : {})
  }
  state.codexLeadStateByPaneKey.set(paneKey, record)
  return record
}

/** Interrupt records cancellation; late Stops restate the ended turn's verdict until a new turn clears it. */
export function codexLeadOutcomeForEvent(
  eventName: unknown,
  previous: CodexLeadTurnState | undefined,
  nextState: CodexLeadTurnState['state']
): Pick<CodexLeadTurnState, 'outcome' | 'failure'> {
  if (eventName === 'Interrupt') {
    return { outcome: 'cancellation' }
  }
  return nextState === 'done' && previous?.state === 'done' && previous.outcome
    ? {
        outcome: previous.outcome,
        ...(previous.outcome === 'failure' && previous.failure ? { failure: previous.failure } : {})
      }
    : {}
}

/** The combined row state for a Codex pane: the root record and its roster through the same
 *  fold every other lane uses. */
export function resolveCodexPaneStatus(
  state: HookListenerState,
  paneKey: string,
  record: Pick<CodexLeadTurnState, 'state'>
): AgentLeadStatusResolution {
  return foldAgentLeadStatus({
    leadState: record.state,
    childWorkLiveness: codexRosterChildWorkLiveness(state.codexSubagentRosterByPaneKey.get(paneKey))
  })
}

/** The `mainAgent` fact a Codex row publishes, straight from the root record. */
export function codexMainAgentStatusForPayload(
  record: CodexLeadTurnState | undefined
): AgentMainAgentStatus | undefined {
  return record
    ? {
        state: record.state,
        ...(record.state === 'done' && record.outcome ? { outcome: record.outcome } : {}),
        ...(record.state === 'done' && record.outcome === 'failure' && record.failure
          ? { failure: record.failure }
          : {}),
        stateStartedAt: record.stateStartedAt
      }
    : undefined
}

export function seedCodexStateFromSnapshot(
  state: HookListenerState,
  paneKey: string,
  payload: Pick<ParsedAgentStatusPayload, 'model' | 'state' | 'subagents' | 'mainAgent'>
): void {
  const snapshots = payload.subagents ?? []
  if (snapshots.length > 0 && !state.codexSubagentRosterByPaneKey.has(paneKey)) {
    seedCodexSubagentRoster(getOrCreateCodexSubagentRoster(state, paneKey), snapshots)
  }
  if (!state.codexLeadStateByPaneKey.has(paneKey)) {
    const mainAgent = payload.mainAgent
    // Restarted relay child hooks lack root model; seed from durable mainAgent, inferring only for older rows.
    if (mainAgent && mainAgent.state !== 'blocked') {
      setCodexMainAgentTurnState(state, paneKey, {
        state: mainAgent.state,
        ...(mainAgent.outcome ? { outcome: mainAgent.outcome } : {}),
        ...(mainAgent.failure ? { failure: mainAgent.failure } : {}),
        stateStartedAt: mainAgent.stateStartedAt,
        model: payload.model
      })
      return
    }
    setCodexMainAgentTurnState(state, paneKey, {
      // Aggregate child waiting does not prove the root waited.
      state:
        payload.state === 'done'
          ? 'done'
          : payload.state === 'waiting' &&
              !snapshots.some((snapshot) => snapshot.state === 'waiting')
            ? 'waiting'
            : 'working',
      model: payload.model
    })
  }
}

/** Sync the Codex lead record when the server infers an interrupt, so delayed child events cannot restore stale working state. */
export function markCodexLeadTurnInterrupted(state: HookListenerState, paneKey: string): void {
  const lead = state.codexLeadStateByPaneKey.get(paneKey)
  setCodexMainAgentTurnState(state, paneKey, {
    state: 'done',
    outcome: 'cancellation',
    model: lead?.model
  })
}

/** The root state a Codex hook event implies; auto-allowed request_user_input still blocks on PreToolUse (Codex 0.145+). */
export function codexHookEventState(
  eventName: unknown,
  toolName: string | undefined
): CodexLeadTurnState['state'] | undefined {
  switch (eventName) {
    case 'Stop':
    case 'Interrupt':
    case 'SessionStart':
      return 'done'
    case 'PermissionRequest':
      return 'waiting'
    case 'PreToolUse':
      return isAskUserQuestionTool(toolName) ? 'waiting' : 'working'
    case 'UserPromptSubmit':
    case 'PostToolUse':
      return 'working'
    default:
      return undefined
  }
}

function codexLeadStateForHookEvent(
  eventName: string | undefined,
  normalizedState?: ParsedAgentStatusPayload['state'],
  toolName?: string,
  hostLeadState?: AgentMainAgentStatus['state']
): CodexLeadTurnState['state'] | undefined {
  // Preserve execution-host reviewer ownership; event names alone would turn every relayed approval into waiting.
  if (eventName === 'PermissionRequest' && normalizedState === 'working') {
    return 'working'
  }
  // The execution host tracks Codex's async questions; its waiting lead outlasts the events around it.
  // An approval can cover the question and the tool name outlive it, so trust it only without that lead.
  if (
    normalizedState === 'waiting' &&
    (hostLeadState ? hostLeadState === 'waiting' : toolName === CODEX_ASYNC_QUESTION_TOOL)
  ) {
    return 'waiting'
  }
  return codexHookEventState(eventName, toolName)
}

/** Which children an unlabelled relayed poll may retire by omitting them. */
export type CodexRemoteRosterAuthority = {
  /** Current relay connection session; a restarted guest rebuilds only part of its roster. */
  relaySession: string
  /** The relay shed the roster to fit a frame, so an absent list proves nothing. */
  rosterShed: boolean
}

/** Retire children the current relay session listed but this poll no longer does. */
function pruneCodexRosterFromRemotePoll(
  roster: CodexSubagentRoster,
  payload: ParsedAgentStatusPayload,
  authority: CodexRemoteRosterAuthority
): void {
  // Aggregate done means the guest has no live children, even when its roster was shed.
  if (!payload.subagents && authority.rosterShed && payload.state !== 'done') {
    return
  }
  const listedIds = new Set(payload.subagents?.map((child) => child.id))
  for (const [id, child] of roster) {
    if (child.reportedBy === authority.relaySession && !listedIds.has(id)) {
      roster.delete(id)
    }
  }
}

function reconcileRemoteRoster(
  roster: CodexSubagentRoster,
  payload: ParsedAgentStatusPayload,
  eventName: string | undefined,
  authority?: CodexRemoteRosterAuthority
): void {
  if (payload.subagents) {
    seedCodexSubagentRoster(roster, payload.subagents, authority?.relaySession)
  }
  // A working aggregate rules out waits only among children this relay has observed.
  if (authority?.rosterShed && payload.state === 'working' && payload.mainAgent) {
    for (const child of roster.values()) {
      if (child.reportedBy === authority.relaySession && child.state === 'waiting') {
        child.state = 'working'
        child.openQuestion = undefined
        child.questionDigest = undefined
      }
    }
  }
  // Polls restate the last hook's child attribution, so agentId does not narrow the guest's roster.
  if (!eventName && payload.mainAgent && authority) {
    pruneCodexRosterFromRemotePoll(roster, payload, authority)
  }
}

/** Why: relay restarts lose lead/roster state; merge child events into main's longer-lived cache. */
export function reconcileRemoteCodexState(
  state: HookListenerState,
  paneKey: string,
  eventName: string | undefined,
  agentId: string | undefined,
  payload: ParsedAgentStatusPayload,
  previous: ParsedAgentStatusPayload | undefined,
  remoteRosterAuthority?: CodexRemoteRosterAuthority
): ParsedAgentStatusPayload {
  if (previous?.agentType === 'codex') {
    seedCodexStateFromSnapshot(state, paneKey, previous)
  } else {
    seedCodexStateFromSnapshot(state, paneKey, payload)
  }

  // Why: older relays send child identity without roster snapshots; keep their already-normalized aggregate authoritative.
  if (agentId && !payload.subagents && !state.codexSubagentRosterByPaneKey.has(paneKey)) {
    return payload
  }
  const roster = getOrCreateCodexSubagentRoster(state, paneKey)
  reconcileRemoteRoster(roster, payload, eventName, remoteRosterAuthority)
  if (agentId) {
    if (eventName === 'SubagentStop') {
      finishCodexSubagent(roster, agentId)
    }
  } else {
    const leadState = codexLeadStateForHookEvent(
      eventName,
      payload.state,
      payload.toolName,
      payload.mainAgent?.state
    )
    if (
      eventName === 'SessionStart' ||
      (eventName === 'Stop' &&
        !payload.subagents &&
        (!remoteRosterAuthority?.rosterShed || payload.state === 'done'))
    ) {
      roster.clear()
    }
    if (leadState) {
      const previousLead = state.codexLeadStateByPaneKey.get(paneKey)
      setCodexMainAgentTurnState(state, paneKey, {
        state: leadState,
        ...codexLeadOutcomeForEvent(eventName, previousLead, leadState),
        ...(eventName === 'UserPromptSubmit' && payload.mainAgent?.state === 'working'
          ? { stateStartedAt: payload.mainAgent.stateStartedAt }
          : {}),
        model: payload.model ?? previousLead?.model
      })
    }
  }

  if (!eventName && !agentId && payload.mainAgent && payload.mainAgent.state !== 'blocked') {
    setCodexMainAgentTurnState(state, paneKey, {
      ...payload.mainAgent,
      state: payload.mainAgent.state,
      model: payload.model ?? state.codexLeadStateByPaneKey.get(paneKey)?.model
    })
  } else if (
    !eventName &&
    payload.mainAgent &&
    payload.mainAgent.state !== 'blocked' &&
    payload.model
  ) {
    const currentLead = state.codexLeadStateByPaneKey.get(paneKey)
    if (currentLead && currentLead.model !== payload.model) {
      setCodexMainAgentTurnState(state, paneKey, { ...currentLead, model: payload.model })
    }
  }
  const lead = state.codexLeadStateByPaneKey.get(paneKey)
  if (!lead) {
    return payload
  }
  const folded = resolveCodexPaneStatus(state, paneKey, lead)
  // On reconnect the guest may know about siblings absent from the partial roster.
  const resolution =
    remoteRosterAuthority?.rosterShed &&
    (payload.state === 'waiting' || (payload.state === 'working' && folded.stateName === 'done'))
      ? { stateName: payload.state, workingMode: payload.workingMode }
      : folded
  // Child hooks often omit root prompts; keep the last label across relay restarts.
  const prompt =
    agentId && payload.prompt.length === 0 && previous?.agentType === 'codex'
      ? previous.prompt
      : payload.prompt
  return {
    ...payload,
    prompt,
    state: resolution.stateName,
    workingMode: resolution.workingMode,
    interrupted:
      resolution.stateName === 'done' && mainAgentTurnInterrupted(lead) ? true : undefined,
    model: lead.model ?? payload.model,
    subagents: codexRosterToSnapshots(roster),
    // Why: main's cache outlives a relay restart, so it is the main agent fact for a relayed row too.
    mainAgent: codexMainAgentStatusForPayload(lead)
  }
}
