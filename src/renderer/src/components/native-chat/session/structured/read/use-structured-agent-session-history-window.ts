import { useCallback, useEffect, useRef, useState } from 'react'
import { AGENT_SESSION_HISTORY_MAX_LIMIT } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { NativeChatFindHit } from '#shared/native-chat/find/native-chat-session-find'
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
  // Only a jump that lands replaces the window: a failed or aborted one leaves it paging.
  const latestJump = useRef(0)
  const shownGeneration = useRef(0)

  const returnToLive = useCallback(() => {
    shownGeneration.current = ++latestJump.current
    setShown(null)
    setPending(null)
  }, [])
  // A new chat or a /clear's new epoch leaves the window's rows behind.
  useEffect(() => returnToLive, [returnToLive, sessionId, epoch])

  const read = useCallback(
    (cursor: { epoch: string; sequence: number } | null, signal?: AbortSignal) =>
      callStructuredAgentSession(
        target,
        'agentSession.history',
        {
          sessionId,
          ...(cursor ? { direction: 'before', cursor } : { direction: 'tail' }),
          limit: AGENT_SESSION_HISTORY_MAX_LIMIT
        },
        signal ? { signal } : undefined
      ),
    [sessionId, target]
  )

  /** Show the match and the messages that follow it without loading the gap to the live tail. */
  const open = useCallback(
    async (hit: NativeChatFindHit, signal?: AbortSignal): Promise<boolean> => {
      if (!epoch || signal?.aborted) {
        return false
      }
      const at = ++latestJump.current
      const end = hit.sequence + 1
      const before = hit.contextBefore ?? end
      const current = () => !signal?.aborted && at === latestJump.current
      const load = async (sequence: number | 'tail') => {
        const cursor = sequence === 'tail' ? null : { epoch, sequence }
        const result = await read(cursor, signal).catch(() => null)
        // A tail request carries no cursor, so the host cannot detect a /clear for us.
        return result?.ok && result.page.epoch === epoch ? result.page : null
      }
      const matches = (item: { itemId: string }) => item.itemId === hit.itemId
      let page = await load(before)
      // Tool rows or the byte limit can push the match out of the page. Give the hit priority.
      if (current() && before !== end && page && !page.items.some(matches)) {
        if (shown?.state.items.some(matches)) {
          return false
        }
        page = await load(end)
      }
      if (!current() || !page?.items.some(matches)) {
        return false
      }
      shownGeneration.current = at
      setShown({
        generation: at,
        state: reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
          type: 'history-page',
          page
        })
      })
      return true
    },
    [epoch, read, shown]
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
    returnToLive
  }
}
