import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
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

type HistoryWindow = {
  generation: number
  state: StructuredAgentSessionState
  /** One page can't hold the window's last match and the messages after it. */
  endIsFixed?: boolean
}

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
    (cursor: { epoch: string; sequence: number } | undefined, signal?: AbortSignal) =>
      callStructuredAgentSession(
        target,
        'agentSession.history',
        {
          sessionId,
          direction: cursor ? 'before' : 'tail',
          cursor,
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
      const { contextBefore = end } = hit
      const current = () => !signal?.aborted && at === latestJump.current
      const load = (sequence: number | null) =>
        read(sequence === null ? undefined : { epoch, sequence }, signal).catch(() => null)
      const matches = (item: { itemId: string }) => item.itemId === hit.itemId
      let result = await load(contextBefore)
      let endIsFixed = false
      // Tool rows or the byte limit can push the match out of the page. Give the hit priority.
      if (current() && contextBefore !== end && result?.ok && !result.page.items.some(matches)) {
        if (shown?.state.items.some(matches)) {
          setShown((latest) =>
            latest?.generation === shown.generation ? { ...latest, endIsFixed: true } : latest
          )
          return false
        }
        endIsFixed = true
        result = await load(end)
      }
      // A tail read carries no cursor, so the host can't refuse it after a /clear.
      if (
        !current() ||
        !result?.ok ||
        result.page.epoch !== epoch ||
        !result.page.items.some(matches)
      ) {
        return false
      }
      shownGeneration.current = at
      setShown({
        generation: at,
        endIsFixed,
        state: reduceStructuredAgentSession(EMPTY_STRUCTURED_AGENT_SESSION, {
          type: 'history-page',
          page: result.page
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
    endIsFixed: shown?.endIsFixed ?? false,
    // Derived from the window it was read for, so replacing the window can never leave it latched.
    loadingOlder: shown !== null && pending === shown.generation,
    generation: shown?.generation ?? 0,
    loadOlder,
    open,
    returnToLive,
    beginQuestionLive
  }
}
