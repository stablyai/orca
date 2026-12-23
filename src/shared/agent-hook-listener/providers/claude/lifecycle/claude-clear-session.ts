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
  consumeRejectedClear: () => void
  recordEmission: () => void
} = {
  markers: {},
  observeEnd: () => {},
  consumeRejectedClear: () => {},
  recordEmission: () => {}
}

/** Captures Claude /clear correlation before provider folds advance claudeSessionOwnerByPaneKey. */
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
  const {
    state,
    source,
    paneKey,
    eventName,
    hookPayload,
    continuesOwnerSession,
    previousStatus,
    sessionId,
    isReplay
  } = args
  if (!isMainClaudeHookEvent(source, hookPayload)) {
    return NOOP_CLEAR_CONTEXT
  }
  const clearState = state.claudeClearSessionByPaneKey.get(paneKey)
  const continuesFromSession = continuesOwnerSession
    ? ((!isReplay ? clearState?.pending : undefined) ??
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
  return {
    markers,
    observeEnd() {
      if (isReplay || !sessionId || eventName !== 'SessionEnd') {
        return
      }
      const current = state.claudeClearSessionByPaneKey.get(paneKey)
      if (hookPayload.reason === 'clear') {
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
    consumeRejectedClear() {
      if (isReplay || !markers.continuesOwnerSession) {
        return
      }
      const current = state.claudeClearSessionByPaneKey.get(paneKey)
      if (current?.pending !== undefined) {
        setClaudeClearSession(state, paneKey, { consumed: current.consumed })
      } else if (sessionId && markers.continuesFromSession !== undefined) {
        setClaudeClearSession(state, paneKey, { consumed: markers.continuesFromSession })
      }
    },
    recordEmission() {
      if (isReplay || !sessionId) {
        return
      }
      const current = state.claudeClearSessionByPaneKey.get(paneKey)
      if (markers.continuesOwnerSession) {
        if (current?.pending !== undefined) {
          setClaudeClearSession(state, paneKey, { consumed: current.consumed })
        } else if (markers.continuesFromSession !== undefined) {
          setClaudeClearSession(state, paneKey, { consumed: markers.continuesFromSession })
        }
      } else if (eventName !== 'SessionEnd' && current) {
        const owner = previousStatus?.agentPresence
        const clearsOrphanedPending =
          eventName === 'UserPromptSubmit' &&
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
