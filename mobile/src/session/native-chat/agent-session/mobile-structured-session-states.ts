import { useMemo, useSyncExternalStore } from 'react'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionAction,
  type StructuredAgentSessionState
} from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { onlyReplyTextAhead } from '#shared/agent-session/view/live-read/streamed-reply-text-ahead'
import {
  reduceStructuredChatState,
  storedStructuredSessionState
} from '../transcript/persistence/mobile-native-chat-transcript-writer'
import { mobileStructuredTranscript } from '../transcript/projection/mobile-structured-transcript-rows'
import { mobileStructuredAgentSessionWorking } from './mobile-structured-agent-session-working'

const MAX_RETAINED_SESSION_STATES = 32

export type MobileStructuredSessionStates = {
  subscribe: (listener: () => void) => () => void
  /** Whether a read already holds this chat, past its stored copy. */
  has: (sessionKey: string) => boolean
  read: (sessionKey: string | null) => StructuredAgentSessionState
  apply: (sessionKey: string, action: StructuredAgentSessionAction) => void
}

/** One surface's chats, kept so a tab switch shows each at once; bounded so offline switches cannot grow it. */
export function createMobileStructuredSessionStates(): MobileStructuredSessionStates {
  const states = new Map<string, StructuredAgentSessionState>()
  const listeners = new Set<() => void>()
  const read = (sessionKey: string | null): StructuredAgentSessionState =>
    (sessionKey === null
      ? null
      : (states.get(sessionKey) ?? storedStructuredSessionState(sessionKey))) ??
    EMPTY_STRUCTURED_AGENT_SESSION
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    has: (sessionKey) => states.has(sessionKey),
    read,
    apply: (sessionKey, action) => {
      const previous = read(sessionKey)
      const next = reduceStructuredChatState(previous, action, Date.now())
      if (next === previous) {
        return
      }
      states.delete(sessionKey)
      states.set(sessionKey, next)
      for (const oldest of states.keys()) {
        if (states.size <= MAX_RETAINED_SESSION_STATES) {
          break
        }
        states.delete(oldest)
      }
      for (const listener of listeners) {
        listener()
      }
    }
  }
}

/** The chat's state, kept while a working agent's reply only grows when `mayHold` allows it:
 *  the transcript draws that text by itself, so the screen around it has nothing to redraw. */
export function useMobileStructuredSessionState(
  states: MobileStructuredSessionStates,
  sessionKey: string | null,
  mayHold: () => boolean
): { state: StructuredAgentSessionState; retained: boolean } {
  const getSnapshot = useMemo(() => {
    let held: StructuredAgentSessionState | null = null
    return () => {
      const next = states.read(sessionKey)
      if (
        held === null ||
        (held !== next &&
          !(
            mayHold() &&
            mobileStructuredAgentSessionWorking(next) &&
            onlyReplyTextAhead(held, next, mobileStructuredTranscript.messages)
          ))
      ) {
        held = next
      }
      return held
    }
  }, [mayHold, sessionKey, states])
  const readRetained = (): boolean => sessionKey !== null && states.has(sessionKey)
  return {
    state: useSyncExternalStore(states.subscribe, getSnapshot, getSnapshot),
    retained: useSyncExternalStore(states.subscribe, readRetained, readRetained)
  }
}
