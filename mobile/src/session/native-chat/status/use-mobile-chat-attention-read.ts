import { useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import { AGENT_SESSION_PHONE_ATTENTION_ACK_RUNTIME_CAPABILITY } from '#shared/agent-session/view/agent-session-attention-capabilities'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { structuredAttentionReadObservation } from '#shared/agent-session/view/structured-attention-read-observation'
import { useAppActive } from '../../../hooks/use-now'
import { RouteBackActiveContext, ScreenCoveredContext } from '../../../navigation/route-shown'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useRouteRelaysCapability } from '../../../worktree/execution-hosts/workspace-server-context'
import { callAgentSession } from '../agent-session/mobile-structured-agent-session-rpc'
import { isPageUnderModal, onPageModalClosed } from './page-modal-cover'

/** How far a chat's live transcript reaches; null while it loads, is offline or shows only a saved copy. */
export type MobileChatAttentionRead = {
  client: RpcClient
  sessionId: string
  observedCursor: AgentJournalCursor
  observationKey: string
}

export function useMobileChatAttentionReadState(args: {
  client: RpcClient | null
  sessionId: string | null
  supported: boolean
  online: boolean
  state: StructuredAgentSessionState
  savedAt: number | null
}): MobileChatAttentionRead | null {
  const { client, sessionId, supported, online, state, savedAt } = args
  return useMemo(
    () =>
      supported &&
      online &&
      client &&
      sessionId &&
      state.status === 'ready' &&
      state.cursor &&
      savedAt === null
        ? {
            client,
            sessionId,
            observedCursor: state.cursor,
            observationKey: structuredAttentionReadObservation(state)
          }
        : null,
    [client, online, savedAt, sessionId, state, supported]
  )
}

/** Calls once when the mark shows above what covers the list's end: while a prompt rises, rows run on under it. */
function onEndMarkSeen(endMark: Element, onSeen: () => void): () => void {
  const list = endMark.closest<HTMLElement>('[data-chat-end-anchored]')
  let covered = -1
  let observer: IntersectionObserver | null = null
  const watch = (): void => {
    const now = Number.parseFloat(list?.style.paddingBottom ?? '') || 0
    if (now === covered) {
      return
    }
    covered = now
    observer?.disconnect()
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.at(-1)?.isIntersecting) {
          stop()
          onSeen()
        }
      },
      // A pixel to spare, as the resting end meets the composer's edge.
      covered > 1 ? { root: list, rootMargin: `0px 0px ${1 - covered}px 0px` } : undefined
    )
    observer.observe(endMark)
  }
  // Padding that comes or goes may leave the content's size alone, so watch the whole box.
  const resized = list && typeof ResizeObserver === 'function' ? new ResizeObserver(watch) : null
  const stop = (): void => {
    observer?.disconnect()
    resized?.disconnect()
  }
  watch()
  if (list) {
    resized?.observe(list, { box: 'border-box' })
  }
  return stop
}

/** Tells the host this chat was read, once per settled turn or prompt as the desktop does.
 *  `endMark` sits after the transcript's last row; a parked reader, who has it off screen, has not seen it. */
export function useMobileChatAttentionRead(
  read: MobileChatAttentionRead | null,
  endMark: HostInstance | null
): void {
  const observationKey = read?.observationKey ?? null
  const [seen, setSeen] = useState<string | null>(null)
  useEffect(() => {
    if (observationKey === null || !(typeof Element === 'function' && endMark instanceof Element)) {
      return
    }
    const stop = onEndMarkSeen(endMark, () => setSeen(observationKey))
    return () => {
      stop()
      setSeen(null)
    }
  }, [endMark, observationKey])
  const active = useAppActive()
  const topRoute = useContext(RouteBackActiveContext)
  const covered = useContext(ScreenCoveredContext)
  const relayed = useRouteRelaysCapability(AGENT_SESSION_PHONE_ATTENTION_ACK_RUNTIME_CAPABILITY)
  const onScreen =
    read !== null && active && seen === observationKey && topRoute && !covered && relayed
  const sent = useRef<MobileChatAttentionRead | null>(null)
  const [uncovered, recheck] = useReducer((count: number) => count + 1, 0)
  // An alert can land for a turn already read here, so each new look or reconnect sends again.
  useEffect(
    () => () => {
      sent.current = null
    },
    [onScreen]
  )
  useEffect(() => {
    if (
      !read ||
      !onScreen ||
      (sent.current?.sessionId === read.sessionId &&
        sent.current.observationKey === read.observationKey)
    ) {
      return
    }
    if (isPageUnderModal()) {
      return onPageModalClosed(recheck)
    }
    sent.current = read
    const { client, sessionId, observedCursor } = read
    void callAgentSession(client, 'agentSession.acknowledgeAttention', {
      sessionId,
      observedCursor
    }).catch(() => {})
  }, [onScreen, read, uncovered])
}
