import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AGENT_SESSION_HISTORY_MAX_LIMIT,
  type AgentSessionHistoryResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  oldestStructuredAgentSessionCursor,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { NativeChatOlderPageResult } from '../../../viewport/history/native-chat-pagination'

type HistoryWindow = { generation: number; state: StructuredAgentSessionState }

/** A read-only page of older history shown in place of the live tail, which keeps reading behind it.
 *  Each window is a generation: an older page or a loading flag from a replaced window never lands. */
export function useStructuredAgentSessionHistoryWindow(
  target: RuntimeClientTarget,
  sessionId: string,
  epoch: string | null
) {
  const [shown, setShown] = useState<HistoryWindow | null>(null)
  const [pending, setPending] = useState<number | null>(null)
  const generation = useRef(0)
  const shownRef = useRef(shown)
  shownRef.current = shown

  const returnToLive = useCallback(() => {
    generation.current++
    setShown(null)
    setPending(null)
  }, [])
  // A new chat or a /clear's new epoch leaves the window's rows behind.
  useEffect(() => returnToLive, [returnToLive, sessionId, epoch])

  const read = useCallback(
    (cursor: { epoch: string; sequence: number }) =>
      callStructuredAgentSession<AgentSessionHistoryResult>(target, 'agentSession.history', {
        sessionId,
        direction: 'before',
        cursor,
        limit: AGENT_SESSION_HISTORY_MAX_LIMIT
      }),
    [sessionId, target]
  )

  /** One page ending at this row, however far back it is; nothing between it and the tail loads. */
  const open = useCallback(
    async (sequence: number): Promise<boolean> => {
      if (!epoch) {
        return false
      }
      const at = ++generation.current
      setPending(null)
      const result = await read({ epoch, sequence: sequence + 1 }).catch(() => null)
      if (at !== generation.current || !result?.ok) {
        return false
      }
      setShown({
        generation: at,
        state: reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
          type: 'history-page',
          page: result.page
        })
      })
      return true
    },
    [epoch, read]
  )

  const loadOlder = useCallback(async (): Promise<NativeChatOlderPageResult> => {
    const window = shownRef.current
    const cursor = window && oldestStructuredAgentSessionCursor(window.state)
    if (!window || !cursor || !window.state.hasOlder) {
      return window ? 'exhausted' : 'superseded'
    }
    setPending(window.generation)
    const result = await read(cursor).catch(() => null)
    const current = shownRef.current
    if (current?.generation !== window.generation) {
      return 'superseded'
    }
    setPending(null)
    if (!result?.ok) {
      return 'failed'
    }
    const state = reduceStructuredAgentSession(current.state, {
      type: 'older-page',
      requestedCursor: cursor,
      page: result.page
    })
    setShown({ generation: window.generation, state })
    return state.items.length > current.state.items.length ? 'applied' : 'exhausted'
  }, [read])

  return {
    state: shown?.state ?? null,
    // Derived from the window it was read for, so replacing the window can never leave it latched.
    loadingOlder: shown !== null && pending === shown.generation,
    generation: shown?.generation ?? 0,
    loadOlder,
    open,
    returnToLive
  }
}
