import { isAskUserQuestionTool } from '../../../agent-status/lifecycle/agent-question-answered-intent'
import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import {
  agentChildWorkLiveness,
  type AgentChildWorkLiveness
} from '../../../agent-status/child-work/agent-status-child-work-liveness'
import {
  continueMainAgentStatus,
  foldAgentLeadStatus
} from '../../../agent-status/lifecycle/agent-lead-status-fold'
import type { AgentMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import type { AgentProviderSessionMetadata } from '../../../agent-session/lifecycle/agent-session-resume'
import type { HookListenerState } from '../../listener-state'
import {
  resolvePrompt,
  resolveToolState,
  shouldIgnoreCompactContinuationUserPromptSubmit
} from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readString } from '../../tool-input-preview'

// A child whose SubagentStop is lost must not hold the lead pane open forever.
const CHILD_INACTIVITY_LIMIT_MS = 45 * 60 * 1000
// Even a child with an open tool must eventually expire if it crashed without PostToolUse/SubagentStop.
const CHILD_OPEN_TOOL_INACTIVITY_LIMIT_MS = 4 * 60 * 60 * 1000
// Cap historical and active child ids per pane so long-lived leads never grow listener memory without bound.
const MAX_HISTORICAL_CHILD_IDS_PER_PANE = 256

type DshRunningChild = {
  lastSeenAt: number
  /** Active tool calls awaiting PostToolUse; long-running tools stay live past the idle limit. */
  openTools: number
}

export type DshPaneState = {
  runningChildren: Map<string, DshRunningChild>
  mainAgent?: AgentMainAgentStatus
}

function getOrCreateDshPaneState(state: HookListenerState, paneKey: string): DshPaneState {
  let entry = state.dshPaneStateByPaneKey.get(paneKey)
  if (!entry) {
    entry = { runningChildren: new Map() }
    state.dshPaneStateByPaneKey.set(paneKey, entry)
  }
  return entry
}

/** Child subagent hooks inherit the pane and must preserve the lead session's identity. */
export function isDshSubagentProviderSession(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  providerSession: AgentProviderSessionMetadata
): AgentProviderSessionMetadata | null | undefined {
  const previous = state.lastStatusByPaneKey.get(paneKey)
  const owner = previous?.payload.agentType === 'dsh' ? previous.providerSession : undefined
  if (
    owner?.id !== providerSession.id &&
    (eventName === 'SubagentStart' ||
      eventName === 'SubagentStop' ||
      state.childSessionIdsByPaneKey.get(paneKey)?.has(providerSession.id) ||
      state.dshPaneStateByPaneKey.get(paneKey)?.runningChildren.has(providerSession.id))
  ) {
    return owner ?? null
  }
  return undefined
}

/** The current DSH lead session recorded on this pane, even after its own turn finished. */
function currentLeadSessionId(state: HookListenerState, paneKey: string): string | undefined {
  const previous = state.lastStatusByPaneKey.get(paneKey)
  return previous?.payload.agentType === 'dsh' && !previous.providerSessionOnly
    ? previous.providerSession?.id
    : undefined
}

/** The session that owns the pane's open DSH row; undefined once its turn or process ended. */
function openLeadSessionId(state: HookListenerState, paneKey: string): string | undefined {
  const previous = state.lastStatusByPaneKey.get(paneKey)
  return previous?.payload.agentType === 'dsh' &&
    !previous.providerSessionOnly &&
    (previous.payload.mainAgent?.state ?? previous.payload.state) !== 'done'
    ? previous.providerSession?.id
    : undefined
}

function readChildSessionId(hookPayload: Record<string, unknown>): string | undefined {
  // agent_id is the child's session id even when the bridge could not resolve the child agent.
  return readString(hookPayload, 'agent_id') ?? readString(hookPayload, 'session_id')
}

/** The bridge stamps child agents' hooks with their own session_id; only SubagentStart names a child. */
function isChildAgentEvent(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  hookPayload: Record<string, unknown>
): boolean {
  const sessionId = readString(hookPayload, 'session_id')
  if (!sessionId) {
    return false
  }
  if (
    state.childSessionIdsByPaneKey.get(paneKey)?.has(sessionId) ||
    state.dshPaneStateByPaneKey.get(paneKey)?.runningChildren.has(sessionId)
  ) {
    return true
  }
  if (eventName !== 'SessionStart' && eventName !== 'UserPromptSubmit') {
    return false
  }
  // A child announces itself before its SubagentStart, always inside a lead turn; an idle lead is being replaced.
  const leadSessionId = openLeadSessionId(state, paneKey)
  return leadSessionId !== undefined && leadSessionId !== sessionId
}

function recordRunningChild(
  state: HookListenerState,
  paneKey: string,
  childSessionId: string,
  now: number
): void {
  let historical = state.childSessionIdsByPaneKey.get(paneKey)
  if (!historical) {
    historical = new Set()
    state.childSessionIdsByPaneKey.set(paneKey, historical)
  }
  historical.delete(childSessionId)
  historical.add(childSessionId)
  while (historical.size > MAX_HISTORICAL_CHILD_IDS_PER_PANE) {
    const oldest = historical.values().next().value
    if (oldest === undefined) {
      break
    }
    historical.delete(oldest)
  }

  const running = getOrCreateDshPaneState(state, paneKey).runningChildren
  const existing = running.get(childSessionId)
  running.delete(childSessionId)
  running.set(childSessionId, { lastSeenAt: now, openTools: existing?.openTools ?? 0 })
  while (running.size > MAX_HISTORICAL_CHILD_IDS_PER_PANE) {
    const oldest = running.keys().next().value
    if (oldest === undefined) {
      break
    }
    running.delete(oldest)
  }
}

function dshChildWorkLiveness(
  state: HookListenerState,
  paneKey: string,
  now: number
): AgentChildWorkLiveness {
  const running = state.dshPaneStateByPaneKey.get(paneKey)?.runningChildren
  if (!running || running.size === 0) {
    return agentChildWorkLiveness([])
  }
  // Stop counting quiet children without removing them so a later hook from a slow call counts again.
  for (const entry of running.values()) {
    const limit =
      entry.openTools > 0 ? CHILD_OPEN_TOOL_INACTIVITY_LIMIT_MS : CHILD_INACTIVITY_LIMIT_MS
    if (now - entry.lastSeenAt < limit) {
      return agentChildWorkLiveness([{ kind: 'agent' }])
    }
  }
  return agentChildWorkLiveness([])
}

/** DSH's Claude-shaped bridge lacks Notification/PermissionRequest. ask_user_question blocks between Pre/PostToolUse; unobservable approval pauses remain working. */
export function normalizeDshEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  if (shouldIgnoreCompactContinuationUserPromptSubmit(eventName, promptText)) {
    return null
  }

  const now = Date.now()
  if (eventName === 'SubagentStart') {
    const childSessionId = readChildSessionId(hookPayload)
    if (childSessionId) {
      recordRunningChild(state, paneKey, childSessionId, now)
    }
    return null
  }

  if (eventName === 'SubagentStop') {
    const childSessionId = readChildSessionId(hookPayload)
    const running = state.dshPaneStateByPaneKey.get(paneKey)?.runningChildren
    if (childSessionId && running) {
      running.delete(childSessionId)
    }
    // If the lead's own turn already ended and was held open solely for background children,
    // settle the pane to done once the last active child stops.
    const previous = state.lastStatusByPaneKey.get(paneKey)
    if (
      previous?.payload.agentType === 'dsh' &&
      !previous.providerSessionOnly &&
      previous.payload.state === 'working' &&
      previous.payload.mainAgent?.state === 'done'
    ) {
      const resolution = foldAgentLeadStatus({
        leadState: 'done',
        childWorkLiveness: dshChildWorkLiveness(state, paneKey, now)
      })
      if (resolution.stateName === 'done') {
        return normalizeAgentStatusPayload({
          state: 'done',
          prompt: previous.payload.prompt,
          agentType: 'dsh',
          lastAssistantMessage: previous.payload.lastAssistantMessage,
          lastAssistantMessageIsToolOutput: previous.payload.lastAssistantMessageIsToolOutput
        })
      }
    }
    return null
  }

  if (isChildAgentEvent(state, paneKey, eventName, hookPayload)) {
    const childSessionId = readString(hookPayload, 'session_id')
    const running = state.dshPaneStateByPaneKey.get(paneKey)?.runningChildren
    const entry = childSessionId ? running?.get(childSessionId) : undefined
    if (childSessionId && running && entry) {
      entry.lastSeenAt = now
      if (eventName === 'PreToolUse') {
        entry.openTools += 1
      } else if (eventName === 'PostToolUse' && entry.openTools > 0) {
        entry.openTools -= 1
      }
      running.delete(childSessionId)
      running.set(childSessionId, entry)
    }
    return null
  }

  const toolName = readString(hookPayload, 'tool_name')
  const sessionId = readString(hookPayload, 'session_id')
  const isSameLeadSession =
    sessionId !== undefined && sessionId === currentLeadSessionId(state, paneKey)

  let stateName: 'working' | 'waiting' | 'done'
  switch (eventName) {
    case 'UserPromptSubmit':
    case 'PostToolUse':
      stateName = 'working'
      break
    case 'PreToolUse':
      stateName = isAskUserQuestionTool(toolName) ? 'waiting' : 'working'
      break
    case 'SessionStart':
      // A compact keeps the lead's session_id while its subagents stay alive; only a replacement clears them.
      if (!isSameLeadSession) {
        state.dshPaneStateByPaneKey.delete(paneKey)
      }
      stateName = 'done'
      break
    case 'Stop':
      stateName = 'done'
      break
    default:
      return null
  }

  const leadSessionId = openLeadSessionId(state, paneKey)
  // A session taking over an unsettled row had its announcements dropped; never show the old turn's prompt.
  const resetOnNewTurn =
    isNewTurnEvent('dsh', eventName) ||
    (sessionId !== undefined && leadSessionId !== undefined && leadSessionId !== sessionId)
  if (sessionId !== undefined && leadSessionId !== undefined && leadSessionId !== sessionId) {
    state.dshPaneStateByPaneKey.delete(paneKey)
  }
  const snapshot = resolveToolState(
    state,
    paneKey,
    extractToolFields('dsh', eventName, hookPayload),
    { resetOnNewTurn }
  )

  // Lead Stop (and same-lead compact SessionStart) never retire background subagents; hold the pane working until all children stop.
  const checkChildWork = eventName === 'Stop' || (eventName === 'SessionStart' && isSameLeadSession)
  const resolution = foldAgentLeadStatus({
    leadState: stateName,
    childWorkLiveness: checkChildWork ? dshChildWorkLiveness(state, paneKey, now) : null
  })
  const heldOpen = resolution.stateName !== stateName
  const dshPane = getOrCreateDshPaneState(state, paneKey)
  const mainAgent = continueMainAgentStatus(dshPane.mainAgent, { state: stateName }, now)
  dshPane.mainAgent = mainAgent

  return normalizeAgentStatusPayload({
    state: resolution.stateName,
    prompt: resolvePrompt(state, paneKey, promptText, { resetOnNewTurn }),
    agentType: 'dsh',
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    // SessionStart includes create/resume/clear/compact and cannot prove turn completion.
    sessionBoundary: eventName === 'SessionStart' ? true : undefined,
    ...(heldOpen ? { mainAgent } : {})
  })
}
