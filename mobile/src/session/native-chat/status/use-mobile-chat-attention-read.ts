import { useContext, useEffect, useEffectEvent, useMemo, useReducer, useRef, useState } from 'react'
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

/** Runs `send` once per `readKey` while its row is on screen, and again on each new look or reconnect.
 *  `endMark` sits after the transcript's last row; a parked reader, who has it off screen, has not seen it. */
export function useReadOnScreen(
  readKey: string | null,
  endMark: HostInstance | null,
  send: () => void
): void {
  const [seen, setSeen] = useState<string | null>(null)
  useEffect(() => {
    if (readKey === null || !(typeof Element === 'function' && endMark instanceof Element)) {
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting) {
        observer.disconnect()
        setSeen(readKey)
      }
    })
    observer.observe(endMark)
    return () => {
      observer.disconnect()
      setSeen(null)
    }
  }, [endMark, readKey])
  const active = useAppActive()
  const topRoute = useContext(RouteBackActiveContext)
  const covered = useContext(ScreenCoveredContext)
  const onScreen = readKey !== null && active && seen === readKey && topRoute && !covered
  const sent = useRef<string | null>(null)
  const [uncovered, recheck] = useReducer((count: number) => count + 1, 0)
  const sendRead = useEffectEvent(send)
  // An alert can land for a turn already read here, so each new look or reconnect sends again.
  useEffect(
    () => () => {
      sent.current = null
    },
    [onScreen]
  )
  useEffect(() => {
    if (!onScreen || sent.current === readKey) {
      return
    }
    if (isPageUnderModal()) {
      return onPageModalClosed(recheck)
    }
    sent.current = readKey
    sendRead()
  }, [onScreen, readKey, uncovered])
}

/** Tells the host this chat was read, once per settled turn or prompt as the desktop does. */
export function useMobileChatAttentionRead(
  read: MobileChatAttentionRead | null,
  endMark: HostInstance | null
): void {
  const relayed = useRouteRelaysCapability(AGENT_SESSION_PHONE_ATTENTION_ACK_RUNTIME_CAPABILITY)
  useReadOnScreen(
    read && relayed ? `${read.sessionId}\n${read.observationKey}` : null,
    endMark,
    () => {
      if (read) {
        const { client, sessionId, observedCursor } = read
        void callAgentSession(client, 'agentSession.acknowledgeAttention', {
          sessionId,
          observedCursor
        }).catch(() => {})
      }
    }
  )
}
