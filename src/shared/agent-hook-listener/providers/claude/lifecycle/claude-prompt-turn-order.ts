import type { HookListenerState } from '../../../listener-state'
import type { AgentHookEventPayload } from '../../../listener-event'
import type { AgentHookSource } from '../../../transport/agent-hook-relay'
import { normalizeClaudePromptId } from '../../../listener-limits'
import { readString } from '../../../tool-input-preview'
import { readFirstString } from '../../../interactive-tool'
import {
  orderClaudeResult,
  withClaudeToolRequestId,
  type ClaudeResultOrder
} from '../../../claude-tool-request-identity'
import { isTurnEndEvent } from '../../../provider-event-routing'
import { isProcessExitSessionEnd } from '../../../hook-envelope'
import { CLAUDE_NEW_SESSION_START_SOURCES } from './claude-session-start-sources'
import {
  isClaudePluginToolCall,
  isClaudePostToolEvent,
  isClaudeToolResult
} from './claude-tool-events'

/** A UserPromptSubmit whose turn already began: it landed late, or was typed into the running turn. */
export const CLAUDE_LATE_PROMPT_SUBMIT_EVENT = 'UserPromptSubmit:late'

/** A PostToolUse whose turn already ended: it can still name background work, never the pane's status. */
export const CLAUDE_LATE_TOOL_RESULT_EVENT = 'PostToolUse:late'

// Why 16: a late prompt trails its own turn by milliseconds; this only has to outlast a burst of short wakeup turns.
const TURN_IDS_PER_SESSION = 16
const RETIRED_SESSIONS_PER_PANE = 4

/** One pane's Claude turns, keyed by prompt_id; a new prompt_id opens a turn, so the prompt event may arrive late. */
export type ClaudePromptTurns = {
  sessionId: string | undefined
  /** Sessions this pane left; their late prompt or lead turn-end events can still arrive out of order. */
  retiredSessionIds: string[]
  /** The last other session known to be over: its tool results can only be late. One replaced mid-turn is not, since
   *  a nested `claude -p` in its Bash tool shares the pane key. */
  finishedSessionId?: string
  /** Admitted live turn ids, oldest first. Append-only, so no late or replayed event moves a seen turn. */
  turnIds: string[]
  /** Turns only replays after live events reported: older than the live ones, recognized but never current. */
  replayedTurnIds: string[]
  /** A live event arrived; until then only spool replays, in recorded order, fill the turn ids. */
  live: boolean
  /** The newest turn's UserPromptSubmit arrived, so whether a person or a task wakeup started it is known. */
  promptArrived: boolean
  /** The newest turn's Stop, or the session's end, arrived; a stop hook can continue the turn, which a PreToolUse
   *  shows first. */
  ended: boolean
  /** Sessions another one replaced mid-turn, newest last: a nested `claude -p` hands the pane back when it exits. */
  interruptedSessions: ClaudePromptTurns[]
  /** This session took the pane back from one that interrupted it; its next event opens its turn on the row again. */
  returned?: boolean
}

export type ClaudeTurnOrder = {
  eventName: unknown
  /** This live main-agent event is the first of a new Claude turn, or of one a nested session interrupted. */
  opensTurn: boolean
  /** The pane's current turn, the host's native turn key. */
  turnKey?: string
}

function newClaudeSession(sessionId: string | undefined): ClaudePromptTurns {
  return {
    sessionId,
    retiredSessionIds: [],
    turnIds: [],
    replayedTurnIds: [],
    live: false,
    promptArrived: false,
    ended: false,
    interruptedSessions: []
  }
}

/** Makes a session the pane's current one: its own interrupted record, or a new one. */
function switchClaudeSession(
  left: ClaudePromptTurns,
  sessionId: string | undefined
): ClaudePromptTurns {
  const interrupted = left.interruptedSessions.find((session) => session.sessionId === sessionId)
  return {
    ...(interrupted ?? newClaudeSession(sessionId)),
    returned: interrupted !== undefined,
    retiredSessionIds: [
      ...left.retiredSessionIds.filter((id) => id !== sessionId),
      ...(left.sessionId !== undefined ? [left.sessionId] : [])
    ].slice(-RETIRED_SESSIONS_PER_PANE),
    finishedSessionId: left.ended ? left.sessionId : undefined,
    interruptedSessions: [
      ...left.interruptedSessions.filter((session) => session !== interrupted),
      ...(left.ended ? [] : [{ ...left, interruptedSessions: [] }])
    ].slice(-RETIRED_SESSIONS_PER_PANE)
  }
}

/** Closes an ended session's turn; one whose process exited returns the pane to the session it interrupted. */
function endClaudeSession(
  known: ClaudePromptTurns,
  sessionId: string | undefined,
  processExited: boolean
): ClaudePromptTurns {
  if (sessionId !== known.sessionId) {
    return {
      ...known,
      finishedSessionId: sessionId,
      interruptedSessions: known.interruptedSessions.filter(
        (session) => session.sessionId !== sessionId
      )
    }
  }
  const ended = { ...known, ended: true }
  const interrupted = processExited ? known.interruptedSessions.at(-1) : undefined
  return interrupted ? switchClaudeSession(ended, interrupted.sessionId) : ended
}

/** Places an event of a turn this session already opened; null when the turn moved on without it. */
function orderKnownClaudeTurnEvent(
  turns: ClaudePromptTurns,
  eventName: unknown,
  promptId: string,
  isLeadTurnEnd: boolean,
  isReplay: boolean
): ClaudeTurnOrder | null {
  const isPrompt = eventName === 'UserPromptSubmit'
  const current = turns.turnIds.at(-1)
  if (isPrompt && promptId === current) {
    turns.promptArrived = true
  }
  const superseded = current !== undefined && promptId !== current
  if (isLeadTurnEnd && superseded) {
    return null
  }
  if (isClaudePostToolEvent(eventName) && (superseded || turns.ended)) {
    return eventName === 'PostToolUse'
      ? { eventName: CLAUDE_LATE_TOOL_RESULT_EVENT, opensTurn: false, turnKey: current }
      : null
  }
  // A replay after live events is older than what they already said.
  if (!(isReplay && turns.live) && (isLeadTurnEnd || eventName === 'PreToolUse')) {
    turns.ended = isLeadTurnEnd
  }
  if (isPrompt) {
    return { eventName: CLAUDE_LATE_PROMPT_SUBMIT_EVENT, opensTurn: false, turnKey: current }
  }
  const opensTurn = turns.returned === true && !isReplay
  turns.returned = false
  return { eventName, opensTurn, turnKey: current }
}

/**
 * Claude does not wait for Orca's UserPromptSubmit hook, and a StopFailure (or async Stop) hook can land after a newer
 * turn or session has started. The turn is Claude's prompt_id instead: the first admitted main-agent event with an
 * unseen one opens the turn, and that turn's prompt event, late or typed mid-turn, is renamed so nothing treats it as a
 * turn start. Returns null for a lead turn-end event from a superseded turn, a prompt or lead turn-end event from a
 * retired session, or a tool result whose turn or session ended. Call only for admitted events.
 */
function orderClaudeTurn(
  state: HookListenerState,
  source: AgentHookSource,
  paneKey: string,
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  isReplay: boolean
): ClaudeTurnOrder | null {
  const passThrough = { eventName, opensTurn: false }
  // Child events share the lead's prompt_id but say nothing about the lead's turn order.
  // Plugin-made tool calls can run after Stop and do not belong to the lead's turn order either. A permission request
  // always follows its call's PreToolUse, which already placed it; one without a tool_use_id may be a plugin call's.
  if (
    source !== 'claude' ||
    readFirstString(hookPayload, ['agent_id', 'agentId']) !== undefined ||
    isClaudePluginToolCall(hookPayload) ||
    (eventName === 'PermissionRequest' &&
      readFirstString(hookPayload, ['tool_use_id', 'toolUseId']) === undefined)
  ) {
    return passThrough
  }
  const isPrompt = eventName === 'UserPromptSubmit'
  const isLeadTurnEnd = isTurnEndEvent(source, eventName)
  const isToolResult = isClaudePostToolEvent(eventName)
  // These never make their session current, so a late one from a retired session must not switch the pane back.
  if (eventName === 'SessionStart' && !CLAUDE_NEW_SESSION_START_SOURCES.has(hookPayload.source)) {
    return passThrough
  }
  const sessionId = readString(hookPayload, 'session_id')
  const known = state.claudePromptTurnsByPaneKey.get(paneKey)
  if (eventName === 'SessionEnd') {
    if (known && !(isReplay && known.live)) {
      const processExited = isProcessExitSessionEnd(eventName, hookPayload)
      state.claudePromptTurnsByPaneKey.set(
        paneKey,
        endClaudeSession(known, sessionId, processExited)
      )
    }
    return passThrough
  }
  let turns = known
  if (known && sessionId !== undefined && sessionId !== known.sessionId) {
    if (
      ((isPrompt || isLeadTurnEnd) && known.retiredSessionIds.includes(sessionId)) ||
      (isToolResult && known.finishedSessionId === sessionId)
    ) {
      return null
    }
    // Before live delivery, replays restate the recorded session changes in order.
    if (isReplay && known.live) {
      return passThrough
    }
    turns = switchClaudeSession(known, sessionId)
  } else if (!known) {
    turns = newClaudeSession(sessionId)
  }
  if (!turns) {
    return passThrough
  }
  state.claudePromptTurnsByPaneKey.set(paneKey, turns)
  if (!isReplay) {
    turns.live = true
  }
  const promptId = normalizeClaudePromptId(hookPayload.prompt_id)
  if (promptId === undefined) {
    return passThrough
  }
  if (turns.turnIds.includes(promptId) || turns.replayedTurnIds.includes(promptId)) {
    return orderKnownClaudeTurnEvent(turns, eventName, promptId, isLeadTurnEnd, isReplay)
  }
  if (isReplay && turns.live) {
    // A replay after live events is older than them; it is recognized but never becomes the current turn.
    turns.replayedTurnIds = [...turns.replayedTurnIds, promptId].slice(-TURN_IDS_PER_SESSION)
    // Its prompt event is an older turn's: settle it as late so it never shows the pane working.
    return { eventName: isPrompt ? CLAUDE_LATE_PROMPT_SUBMIT_EVENT : eventName, opensTurn: false }
  }
  turns.turnIds = [...turns.turnIds, promptId].slice(-TURN_IDS_PER_SESSION)
  turns.returned = false
  turns.promptArrived = isPrompt
  turns.ended = isLeadTurnEnd
  // Spool replay before live events restates recorded turns in order; the pane's first observed event (Orca started
  // mid-turn) cannot tell a new turn from a running one. Neither opens a turn.
  return { eventName, opensTurn: known !== undefined && !isReplay, turnKey: promptId }
}

/** Where an event falls among its pane's turns and tool calls. */
export type ClaudeEventOrder = ClaudeResultOrder & { opensTurn?: boolean }

type ClaudeHookOrder = ClaudeTurnOrder &
  ClaudeResultOrder & {
    hookPayload: Record<string, unknown>
    hostTurnSignals: Pick<AgentHookEventPayload, 'nativeTurnKey' | 'opensTurn'>
  }

/** Orders an admitted hook into its Claude turn and names a Claude PermissionRequest's request once, so the listener
 * and every receiver settle the same one. Null drops the event. */
export function orderClaudeHook(
  state: HookListenerState,
  source: AgentHookSource,
  paneKey: string,
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  options: { isReplay?: boolean }
): ClaudeHookOrder | null {
  const order = orderClaudeTurn(
    state,
    source,
    paneKey,
    eventName,
    hookPayload,
    options.isReplay === true
  )
  if (!order) {
    return null
  }
  const hostTurnSignals = {
    ...(order.turnKey ? { nativeTurnKey: order.turnKey } : {}),
    ...(order.opensTurn ? { opensTurn: true as const } : {})
  }
  if (source !== 'claude') {
    return { ...order, hookPayload, hostTurnSignals }
  }
  return {
    ...order,
    hostTurnSignals,
    // An event that opens a turn retires every call before it.
    ...(isClaudeToolResult(order.eventName) && !order.opensTurn
      ? orderClaudeResult(state, paneKey, hookPayload)
      : {}),
    hookPayload: withClaudeToolRequestId(
      state,
      paneKey,
      order.eventName,
      hookPayload,
      order.opensTurn
    )
  }
}

/** The pane's newest Claude turn has not yet said whether a person or a task wakeup started it. */
export function isClaudeTurnStartUnclassified(state: HookListenerState, paneKey: string): boolean {
  const turns = state.claudePromptTurnsByPaneKey.get(paneKey)
  return turns !== undefined && turns.turnIds.length > 0 && !turns.promptArrived
}

/** A late event belongs to the pane's newest turn, not an older one. */
export function isCurrentClaudeTurn(
  state: HookListenerState,
  paneKey: string,
  hookPayload: Record<string, unknown>
): boolean {
  const promptId = normalizeClaudePromptId(hookPayload.prompt_id)
  return (
    promptId !== undefined &&
    state.claudePromptTurnsByPaneKey.get(paneKey)?.turnIds.at(-1) === promptId
  )
}
