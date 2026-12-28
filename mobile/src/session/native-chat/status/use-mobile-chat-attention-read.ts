import { useContext, useEffect, useMemo, useReducer, useRef } from 'react'
import type { AgentJournalCursor } from '../../../../../src/shared/agent-session/journal/agent-session-journal-identity'
import { AGENT_SESSION_PHONE_ATTENTION_ACK_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/view/agent-session-attention-capabilities'
import type { StructuredAgentSessionState } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { structuredAttentionReadObservation } from '../../../../../src/shared/agent-session/view/structured-attention-read-observation'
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

/** Tells the host this chat was read up to what is on screen, once per settled turn or prompt as the desktop does. */
export function useMobileChatAttentionRead(
  read: MobileChatAttentionRead | null,
  shown: boolean
): void {
  const active = useAppActive()
  const topRoute = useContext(RouteBackActiveContext)
  const covered = useContext(ScreenCoveredContext)
  const relayed = useRouteRelaysCapability(AGENT_SESSION_PHONE_ATTENTION_ACK_RUNTIME_CAPABILITY)
  const onScreen = read !== null && active && shown && topRoute && !covered && relayed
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
