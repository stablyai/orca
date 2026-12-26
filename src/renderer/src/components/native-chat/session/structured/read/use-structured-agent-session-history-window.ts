import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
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
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'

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
  const latestJump = useRef(0)
  const shownGeneration = useRef(0)
  const host = target.kind === 'local' ? 'local' : target.environmentId
  useLayoutEffect(
    () => () => {
      shownGeneration.current = ++latestJump.current
    },
    [host, sessionId, epoch]
  )

  const returnToLive = useCallback(() => {
    shownGeneration.current = ++latestJump.current
    setShown(null)
    setPending(null)
  }, [])
  const beginQuestionLive = useCallback(() => {
    if (!shown || shown.generation !== shownGeneration.current) {
      return null
    }
    const saved = shown.state
    const at = ++latestJump.current
    shownGeneration.current = at
    setShown(null)
    setPending(null)
    let active = true
    return {
      restore: (isCurrent: () => boolean = () => true): number | null => {
        if (!active || latestJump.current !== at || shownGeneration.current !== at) {
          return null
        }
        active = false
        const next = ++latestJump.current
        shownGeneration.current = next
        setShown((current) =>
          latestJump.current === next && shownGeneration.current === next && isCurrent()
            ? { generation: next, state: saved }
            : current
        )
        setPending(null)
        return next
      },
      discard: (): void => {
        active = false
      }
    }
  }, [shown])
  // A new chat or a /clear's new epoch leaves the window's rows behind.
  useEffect(() => returnToLive, [returnToLive, host, sessionId, epoch])

  const read = useCallback(
    (cursor: { epoch: string; sequence: number }, signal?: AbortSignal) =>
      callStructuredAgentSession<AgentSessionHistoryResult>(
        target,
        'agentSession.history',
        {
          sessionId,
          direction: 'before',
          cursor,
          limit: AGENT_SESSION_HISTORY_MAX_LIMIT
        },
        signal ? { signal } : undefined
      ),
    [sessionId, target]
  )

  /** One page ending at this row, however far back it is; nothing between it and the tail loads. */
  const open = useCallback(
    async (sequence: number, signal?: AbortSignal): Promise<boolean> => {
      if (!epoch || signal?.aborted) {
        return false
      }
      const at = ++latestJump.current
      const result = await read({ epoch, sequence: sequence + 1 }, signal).catch(() => null)
      if (signal?.aborted || at !== latestJump.current || !result?.ok) {
        return false
      }
      shownGeneration.current = at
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
    const cursor = shown && oldestStructuredAgentSessionCursor(shown.state)
    if (!shown || !cursor || !shown.state.hasOlder) {
      return shown ? 'exhausted' : 'superseded'
    }
    setPending(shown.generation)
    const result = await read(cursor).catch(() => null)
    if (shownGeneration.current !== shown.generation) {
      return 'superseded'
    }
    setPending(null)
    if (!result?.ok) {
      return 'failed'
    }
    const action = { type: 'older-page', requestedCursor: cursor, page: result.page } as const
    const grown = reduceStructuredAgentSession(shown.state, action)
    // One reduction: a concurrent page for this window landed first only when the state moved on.
    setShown((current) =>
      current?.generation !== shown.generation
        ? current
        : {
            ...current,
            state:
              current.state === shown.state
                ? grown
                : reduceStructuredAgentSession(current.state, action)
          }
    )
    return grown.items.length > shown.state.items.length ? 'applied' : 'exhausted'
  }, [read, shown])

  return {
    state: shown?.state ?? null,
    // Derived from the window it was read for, so replacing the window can never leave it latched.
    loadingOlder: shown !== null && pending === shown.generation,
    generation: shown?.generation ?? 0,
    loadOlder,
    open,
    returnToLive,
    beginQuestionLive
  }
}
