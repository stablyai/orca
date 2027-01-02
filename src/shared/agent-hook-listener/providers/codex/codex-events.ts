import { sameRollout } from './codex-rollout-paths'
import {
  AGENT_MODEL_MAX_LENGTH,
  normalizeOptionalField
} from '../../../agent-status/contracts/agent-status-field-normalization'
import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'

import {
  mainAgentTurnInterrupted,
  type AgentLeadStatusResolution
} from '../../../agent-status/lifecycle/agent-lead-status-fold'
import {
  codexRosterToSnapshots,
  enrichCodexSubagentIdentity,
  finishCodexSubagent,
  upsertCodexSubagent
} from './codex-subagent-roster'
import {
  codexTranscriptTurnEnd,
  consumeCodexFreshTurnModel,
  reconcileCodexSubagentTranscript,
  type CodexSubagentTranscriptState
} from './codex-subagent-transcript'
import {
  codexTurnApprovalsAreAutoReviewed,
  reconcileCodexSubagentReviewer
} from './codex-subagent-reviewer'
import { readFirstString } from '../../interactive-tool'
import type { HookListenerState } from '../../listener-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readString } from '../../tool-input-preview'
import { applyCodexSessionStart } from './codex-session-start'
import {
  codexHookEventState,
  codexMainAgentStatusForPayload,
  codexLeadOutcomeForEvent,
  getOrCreateCodexSubagentRoster,
  getOrCreateCodexSubagentTranscriptState,
  hasCodexTranscriptSubagents,
  resolveCodexPaneStatus,
  setCodexMainAgentTurnState
} from './codex-state'
import {
  codexWaitBesideQuestion,
  pendingCodexAsyncQuestion,
  trackCodexAsyncQuestions
} from './codex-async-questions'
import { readCodexOpenQuestion, type CodexOpenQuestion } from './codex-open-question'
import { parentReadDeferred, reviewerEvidenceDeferred } from './codex-rollout-prefetch-scope'
import { retireCodexPaneTranscripts } from './codex-pane-transcript-retirement'

export function buildCodexStatusPayload(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  options: AgentLeadStatusResolution & {
    updateLead: boolean
    sessionBoundary?: true
    reviewerOwnsApproval?: boolean
  }
): ParsedAgentStatusPayload | null {
  const reviewed = options.reviewerOwnsApproval === true
  const snapshot = options.updateLead
    ? (codexWaitBesideQuestion(state, paneKey, eventName, hookPayload, reviewed) ??
      resolveToolState(state, paneKey, extractToolFields('codex', eventName, hookPayload), {
        resetOnNewTurn: isNewTurnEvent('codex', eventName)
      }))
    : (state.lastToolByPaneKey.get(paneKey) ?? {})
  const lead = state.codexLeadStateByPaneKey.get(paneKey)
  // A human's approval or blocking question on screen wins; otherwise a waiting row shows the open async question.
  const asyncQuestion =
    options.stateName === 'waiting' && !snapshot.interactivePrompt
      ? pendingCodexAsyncQuestion(state, paneKey)
      : undefined

  return normalizeAgentStatusPayload({
    state: options.stateName,
    workingMode: options.workingMode,
    sessionBoundary: options.sessionBoundary,
    prompt: resolvePrompt(state, paneKey, promptText, {
      resetOnNewTurn: options.updateLead && isNewTurnEvent('codex', eventName)
    }),
    agentType: 'codex',
    model: lead?.model,
    toolName: asyncQuestion?.toolName ?? snapshot.toolName,
    // The snapshot's input belongs to whatever tool runs now, not the question.
    toolInput: asyncQuestion ? asyncQuestion.title : snapshot.toolInput,
    interactivePrompt: asyncQuestion?.prompt ?? snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    interrupted: mainAgentTurnInterrupted(lead),
    subagents: codexRosterToSnapshots(state.codexSubagentRosterByPaneKey.get(paneKey)),
    mainAgent: codexMainAgentStatusForPayload(lead)
  })
}

export function buildCodexChildDrivenStatusPayload(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  // Why: a child event before any root event means the root is mid-turn; nothing else spawns.
  const existingLead = state.codexLeadStateByPaneKey.get(paneKey)
  if (existingLead) {
    const freshTurnModel = consumeCodexFreshTurnModel(
      state.codexSubagentTranscriptByPaneKey.get(paneKey)
    )
    if (freshTurnModel && freshTurnModel !== existingLead.model) {
      setCodexMainAgentTurnState(state, paneKey, { ...existingLead, model: freshTurnModel })
    }
  }
  const lead = state.codexLeadStateByPaneKey.get(paneKey) ?? { state: 'working' as const }
  return buildCodexStatusPayload(state, eventName, '', paneKey, hookPayload, {
    ...resolveCodexPaneStatus(state, paneKey, lead),
    updateLead: false
  })
}

function normalizeCodexSubagentLifecycleEvent(
  state: HookListenerState,
  eventName: 'SubagentStart' | 'SubagentStop',
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  const agentId = readString(hookPayload, 'agent_id')
  if (!agentId) {
    return null
  }
  const roster = getOrCreateCodexSubagentRoster(state, paneKey)
  if (eventName === 'SubagentStart') {
    upsertCodexSubagent(
      roster,
      agentId,
      {
        agentType: readString(hookPayload, 'agent_type'),
        model: readString(hookPayload, 'model'),
        state: 'working',
        fromHook: true
      },
      Date.now()
    )
    enrichCodexSubagentIdentity(
      roster,
      agentId,
      readFirstString(hookPayload, ['transcript_path', 'transcriptPath'])
    )
    const parentPath =
      state.codexSubagentTranscriptByPaneKey.get(paneKey)?.parent.filePath ??
      state.lastStatusByPaneKey.get(paneKey)?.providerSession?.transcriptPath
    if (parentPath) {
      reconcileCodexSubagentTranscript(
        getOrCreateCodexSubagentTranscriptState(state, paneKey),
        roster,
        parentPath
      )
    }
  } else {
    finishCodexSubagent(roster, agentId)
    state.codexSubagentTranscriptByPaneKey.get(paneKey)?.subagents.delete(agentId)
  }
  return buildCodexChildDrivenStatusPayload(state, eventName, paneKey, hookPayload)
}

/** Codex PermissionRequest precedes reviewer/user decisions; suppress reviewer-owned waiting (STA-7698). request_user_input still blocks a human on PreToolUse (#9861). */
function resolveCodexApprovalOwnedState(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  transcriptPath: string | undefined,
  stateName: 'working' | 'waiting' | 'done'
): 'working' | 'waiting' | 'done' {
  // Unread rollout bytes may hold a newer reviewer; show the prompt rather than risk hiding a human's approval.
  if (stateName !== 'waiting' || eventName !== 'PermissionRequest' || reviewerEvidenceDeferred()) {
    return stateName
  }
  return codexTurnApprovalsAreAutoReviewed(
    state.codexSubagentTranscriptByPaneKey.get(paneKey),
    transcriptPath
  )
    ? 'working'
    : stateName
}

function resolveCodexLeadModel(
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  previousLead: { model?: string; lastHookModel?: string } | undefined,
  transcript: CodexSubagentTranscriptState | undefined
): { model: string | undefined; lastHookModel: string | null | undefined } {
  const hookModel = normalizeOptionalField(hookPayload['model'], AGENT_MODEL_MAX_LENGTH)
  const hookModelChanged =
    hookModel !== undefined &&
    (eventName === 'SessionStart' ||
      (previousLead?.lastHookModel !== undefined && hookModel !== previousLead.lastHookModel))
  const freshTurnModel = consumeCodexFreshTurnModel(transcript)
  const priorModel = eventName === 'SessionStart' ? undefined : (previousLead?.model ?? hookModel)
  return {
    model: hookModelChanged ? hookModel : (freshTurnModel ?? priorModel),
    lastHookModel: hookModel ?? (eventName === 'SessionStart' ? null : undefined)
  }
}

/** Reads a child's rollout before its approval is classified; the shared parent rollout fills the whole roster. */
function readChildApprovalRollout(
  state: HookListenerState,
  paneKey: string,
  transcriptPath: string
): void {
  const transcriptState = getOrCreateCodexSubagentTranscriptState(state, paneKey)
  if (sameRollout(transcriptState.parent.filePath, transcriptPath)) {
    reconcileCodexSubagentTranscript(
      transcriptState,
      getOrCreateCodexSubagentRoster(state, paneKey),
      transcriptPath
    )
  } else {
    reconcileCodexSubagentReviewer(transcriptState, transcriptPath)
  }
}

/** Records in the roster what a child's own event says about it. */
function recordCodexChildEvent(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  child: {
    agentId: string
    transcriptPath: string | undefined
    stateName: 'working' | 'waiting' | 'done'
    toolName: string | undefined
    openQuestion: CodexOpenQuestion | undefined
  }
): ReturnType<typeof getOrCreateCodexSubagentRoster> {
  const { agentId, transcriptPath, stateName, toolName, openQuestion } = child
  // Why: reconcile the child rollout reviewer before classifying its approval, including after relay restart.
  const childState = resolveCodexApprovalOwnedState(
    state,
    eventName,
    paneKey,
    transcriptPath,
    stateName
  )
  const roster = getOrCreateCodexSubagentRoster(state, paneKey)
  upsertCodexSubagent(
    roster,
    agentId,
    {
      agentType: readString(hookPayload, 'agent_type'),
      model: readString(hookPayload, 'model'),
      state: childState === 'waiting' ? 'waiting' : 'working',
      fromHook: true,
      newApproval: eventName === 'PermissionRequest' && !!toolName,
      openQuestion
    },
    Date.now()
  )
  return roster
}

/** Reads the root's rollout when the event names it, and notes the question this event opens. */
function readCodexLeadRollout(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  transcriptPath: string | undefined,
  openQuestion: CodexOpenQuestion | undefined
): CodexSubagentTranscriptState | undefined {
  const transcript = transcriptPath
    ? getOrCreateCodexSubagentTranscriptState(state, paneKey)
    : state.codexSubagentTranscriptByPaneKey.get(paneKey)
  if (transcript) {
    if (transcriptPath) {
      const roster = getOrCreateCodexSubagentRoster(state, paneKey)
      reconcileCodexSubagentTranscript(transcript, roster, transcriptPath)
    }
    // Set after the read (unless deferred): unread pre-hook bytes may only reject an earlier question.
    transcript.openQuestion = transcriptPath && !parentReadDeferred() ? openQuestion : undefined
    if (eventName === 'UserPromptSubmit' || eventName === 'SessionStart') {
      transcript.rootTurn.interrupted = false
    }
  }
  return transcript
}

/** Records the root's turn: its state, when it started, how it ended and its model. */
function recordCodexLeadTurn(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  lead: {
    leadState: 'working' | 'waiting' | 'done'
    startsTurn: boolean
    transcript: CodexSubagentTranscriptState | undefined
  }
): ReturnType<typeof setCodexMainAgentTurnState> {
  const { leadState, startsTurn, transcript } = lead
  const previousLead = state.codexLeadStateByPaneKey.get(paneKey)
  const turnId = readString(hookPayload, 'turn_id')
  const sessionId = readString(hookPayload, 'session_id')
  // Why: Codex fires no Stop for a failed turn, so a Stop for one is the rollout's end replayed.
  const turnEnd =
    eventName === 'Stop' && previousLead?.state !== 'done' && turnId !== undefined
      ? codexTranscriptTurnEnd(transcript, turnId)
      : undefined
  const failedTurn = turnEnd?.end === 'failed'
  const { model, lastHookModel } = resolveCodexLeadModel(
    eventName,
    hookPayload,
    previousLead,
    transcript
  )
  return setCodexMainAgentTurnState(state, paneKey, {
    state: leadState,
    ...(startsTurn &&
    ((turnId && turnId !== previousLead?.turnId) ||
      (sessionId && sessionId !== previousLead?.sessionId))
      ? { stateStartedAt: Date.now() }
      : {}),
    ...(failedTurn
      ? { outcome: 'failure' as const, ...(turnEnd.failure ? { failure: turnEnd.failure } : {}) }
      : codexLeadOutcomeForEvent(eventName, previousLead, leadState)),
    model,
    lastHookModel,
    sessionId,
    turnId: turnId ?? (startsTurn ? null : undefined)
  })
}

export function normalizeCodexEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  originalEventName: unknown = eventName
): ParsedAgentStatusPayload | null {
  if (eventName === 'SubagentStart' || eventName === 'SubagentStop') {
    return normalizeCodexSubagentLifecycleEvent(state, eventName, paneKey, hookPayload)
  }

  if (eventName === 'SessionStart' && originalEventName !== 'UserPromptSubmit') {
    const start = applyCodexSessionStart(state, paneKey, {
      sessionId: readString(hookPayload, 'session_id'),
      source: readString(hookPayload, 'source'),
      agentId: readString(hookPayload, 'agent_id'),
      model: normalizeOptionalField(hookPayload.model, AGENT_MODEL_MAX_LENGTH)
    })
    return start && buildCodexStatusPayload(state, eventName, '', paneKey, hookPayload, start)
  }

  const activityEventName =
    eventName === 'SessionStart' && originalEventName === 'UserPromptSubmit'
      ? originalEventName
      : eventName
  const toolName = readString(hookPayload, 'tool_name') ?? readString(hookPayload, 'name')
  const stateName = codexHookEventState(activityEventName, toolName)
  if (!stateName) {
    return null
  }

  const agentId = readString(hookPayload, 'agent_id')
  const transcriptPath = readFirstString(hookPayload, ['transcript_path', 'transcriptPath'])
  if (eventName === 'SessionStart' && !agentId) {
    // New processes must not retain children whose Stop hooks were lost.
    retireCodexPaneTranscripts(state, paneKey)
  }
  if (agentId && transcriptPath && eventName === 'PermissionRequest') {
    readChildApprovalRollout(state, paneKey, transcriptPath)
  }
  const openQuestion = readCodexOpenQuestion(eventName, hookPayload)
  if (agentId) {
    const roster = recordCodexChildEvent(state, eventName, paneKey, hookPayload, {
      agentId,
      transcriptPath,
      stateName,
      toolName,
      openQuestion
    })
    enrichCodexSubagentIdentity(roster, agentId, transcriptPath)
    return buildCodexChildDrivenStatusPayload(state, eventName, paneKey, hookPayload)
  }
  const transcript = readCodexLeadRollout(state, paneKey, eventName, transcriptPath, openQuestion)

  if (eventName === 'Stop' && !hasCodexTranscriptSubagents(state, paneKey)) {
    // Clear the existing roster so missing child Stops cannot reseed stale children from the previous row (CLI0.144).
    getOrCreateCodexSubagentRoster(state, paneKey).clear()
  }
  // Classify with reviewer evidence just read from this turn's rollout, never a prior event.
  const ownedState = resolveCodexApprovalOwnedState(
    state,
    eventName,
    paneKey,
    transcriptPath,
    stateName
  )
  // An open async question needs the user even while Codex keeps working.
  const leadState =
    trackCodexAsyncQuestions(state, paneKey, eventName, hookPayload) && ownedState === 'working'
      ? 'waiting'
      : ownedState
  const record = recordCodexLeadTurn(state, eventName, paneKey, hookPayload, {
    leadState,
    startsTurn: activityEventName === 'UserPromptSubmit',
    transcript
  })
  return buildCodexStatusPayload(state, eventName, promptText, paneKey, hookPayload, {
    ...resolveCodexPaneStatus(state, paneKey, record),
    updateLead: true,
    reviewerOwnsApproval: stateName === 'waiting' && ownedState === 'working'
  })
}
