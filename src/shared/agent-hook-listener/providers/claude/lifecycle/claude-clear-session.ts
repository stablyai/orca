import type { AgentHookEventPayload } from '../../../listener-event'
import type { HookListenerState } from '../../../listener-state'
import { readFirstString } from '../../../interactive-tool'
import { hasAgentPresenceSession } from '../../../../agent-status/process/agent-process-presence'

export type ClaudeClearSessionState = {
  pending?: string
  consumed?: string
}

export type ClaudeContinuationMarkers = {
  continuesOwnerSession?: true
  continuesFromSession?: string
}

function setClaudeClearSession(
  state: HookListenerState,
  paneKey: string,
  next: ClaudeClearSessionState
): void {
  if (next.pending === undefined && next.consumed === undefined) {
    state.claudeClearSessionByPaneKey.delete(paneKey)
  } else {
    state.claudeClearSessionByPaneKey.set(paneKey, {
      ...(next.pending !== undefined ? { pending: next.pending } : {}),
      ...(next.consumed !== undefined ? { consumed: next.consumed } : {})
    })
  }
}

function isMainClaudeHookEvent(source: string, hookPayload: Record<string, unknown>): boolean {
  return source === 'claude' && readFirstString(hookPayload, ['agent_id', 'agentId']) === undefined
}

const NOOP_CLEAR_CONTEXT: {
  markers: ClaudeContinuationMarkers
  observeEnd: () => void
  consumeContinuation: () => void
  recordEmission: () => void
} = {
  markers: {},
  observeEnd: () => {},
  consumeContinuation: () => {},
  recordEmission: () => {}
}

/** Captures Claude /clear and /resume correlation before provider folds advance claudeSessionOwnerByPaneKey. */
export function createClaudeClearSessionContext(args: {
  state: HookListenerState
  source: string
  paneKey: string
  eventName: unknown
  hookPayload: Record<string, unknown>
  continuesOwnerSession: boolean
  previousStatus: AgentHookEventPayload | undefined
  sessionId: string | undefined
  isReplay: boolean
}) {
  const { state, source, paneKey, eventName, hookPayload, previousStatus, sessionId, isReplay } =
    args
  if (!isMainClaudeHookEvent(source, hookPayload)) {
    return NOOP_CLEAR_CONTEXT
  }
  const current = isReplay ? undefined : state.claudeClearSessionByPaneKey.get(paneKey)
  const pending = current?.pending
  // A nested `claude --resume` starts alike; only /resume follows the end of the session it leaves.
  const continuesOwnerSession =
    args.continuesOwnerSession ||
    (eventName === 'SessionStart' && hookPayload.source === 'resume' && pending !== undefined)
  const continuesFromSession = continuesOwnerSession
    ? (pending ??
      state.claudeSessionOwnerByPaneKey.get(paneKey) ??
      (previousStatus?.payload.agentType === 'claude' || previousStatus?.source === 'claude'
        ? previousStatus.providerSession?.id
        : undefined))
    : undefined
  const markers: ClaudeContinuationMarkers = continuesOwnerSession
    ? {
        continuesOwnerSession: true,
        ...(continuesFromSession ? { continuesFromSession } : {})
      }
    : {}
  function consumeContinuation(): void {
    if (isReplay || !continuesOwnerSession) {
      return
    }
    if (current?.pending !== undefined) {
      setClaudeClearSession(state, paneKey, { consumed: current.consumed })
    } else if (sessionId && markers.continuesFromSession !== undefined) {
      setClaudeClearSession(state, paneKey, { consumed: markers.continuesFromSession })
    }
  }
  return {
    markers,
    consumeContinuation,
    observeEnd() {
      if (isReplay || !sessionId || eventName !== 'SessionEnd') {
        return
      }
      if (hookPayload.reason === 'clear' || hookPayload.reason === 'resume') {
        if (current?.consumed === sessionId) {
          setClaudeClearSession(state, paneKey, { pending: current.pending })
        } else {
          setClaudeClearSession(state, paneKey, {
            ...(current?.consumed ? { consumed: current.consumed } : {}),
            pending: sessionId
          })
        }
      } else if (current?.pending === sessionId) {
        setClaudeClearSession(state, paneKey, { consumed: current.consumed })
      }
    },
    recordEmission() {
      if (isReplay || !sessionId) {
        return
      }
      if (markers.continuesOwnerSession) {
        consumeContinuation()
      } else if (eventName !== 'SessionEnd' && current) {
        const owner = previousStatus?.agentPresence
        const clearsOrphanedPending =
          eventName === 'UserPromptSubmit' &&
          owner?.agent === 'claude' &&
          current.pending !== undefined &&
          !hasAgentPresenceSession(owner, current.pending) &&
          hasAgentPresenceSession(owner, sessionId)
        const nextPending =
          clearsOrphanedPending || (eventName === 'SessionStart' && current.pending === sessionId)
            ? undefined
            : current.pending
        const nextConsumed = current.consumed === sessionId ? undefined : current.consumed
        if (nextPending !== current.pending || nextConsumed !== current.consumed) {
          setClaudeClearSession(state, paneKey, { pending: nextPending, consumed: nextConsumed })
        }
      }
    }
  }
}
