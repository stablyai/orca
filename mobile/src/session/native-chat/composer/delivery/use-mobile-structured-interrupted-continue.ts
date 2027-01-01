import { useCallback, useMemo, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import { latestNativeChatOrcaStopCut } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import {
  failNativeChatInterruptedContinue,
  nativeChatInterruptedContinueState,
  NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT,
  nativeChatInterruptedContinueAccepted,
  type NativeChatInterruptedContinueAttempt
} from '#shared/native-chat/transcript/continuation/native-chat-interrupted-continue'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { callAgentSession } from '../../agent-session/mobile-structured-agent-session-rpc'
import { useRouteRelaysCapability } from '../../../../worktree/execution-hosts/workspace-server-context'
import { AGENT_SESSION_PHONE_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/stopping/agent-session-continue-interrupted-capability'
import type { StructuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'

export type MobileStructuredInterruptedContinue = {
  continueAvailable: boolean
  offeredTurnItemId: string | null
  /** The offer stands under "Moved from", not in the reply that was cut on the other computer. */
  offeredAfterMove: boolean
  continueNow: () => void
  failed: boolean
  dismissFailure: () => void
}

// Desktop's Continue on an Orca-stopped turn; the host rechecks the cut before it sends anything.
export function useMobileStructuredInterruptedContinue(
  input: {
    client: RpcClient | null
    sessionId: string | null
    /** Separates sessions so a late answer cannot mark another chat's cut. */
    sessionKey: string
    hostSupport: StructuredAgentSessionHostSupport | null
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
    latestTurn?: AgentSessionLatestTurn | null
  },
  /** Also true while the host may take no turn: Continue starts one. */
  isWorking: boolean
): MobileStructuredInterruptedContinue {
  const { client, sessionId, sessionKey, items, submissions, latestTurn } = input
  const [held, setHeld] = useState({
    sessionKey,
    attempt: NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
  })
  const attempt =
    held.sessionKey === sessionKey ? held.attempt : NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
  // An older paired desktop relaying to a newer server refuses the method from a phone.
  const relayed = useRouteRelaysCapability(
    AGENT_SESSION_PHONE_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY
  )
  const cut = useMemo(
    () => latestNativeChatOrcaStopCut(items, submissions, undefined, latestTurn),
    [items, submissions, latestTurn]
  )
  const { continueAvailable, offeredTurnItemId, failed } = nativeChatInterruptedContinueState({
    capability: !input.hostSupport
      ? 'unknown'
      : input.hostSupport.continueInterrupted && relayed
        ? 'supported'
        : 'unsupported',
    cut,
    isWorking,
    resuming: false,
    attempt
  })
  // Late answers only touch the session they were asked for.
  const updateAttempt = useCallback(
    (
      next: (current: NativeChatInterruptedContinueAttempt) => NativeChatInterruptedContinueAttempt
    ) =>
      setHeld((current) =>
        current.sessionKey === sessionKey ? { sessionKey, attempt: next(current.attempt) } : current
      ),
    [sessionKey]
  )
  const continueNow = useCallback(() => {
    if (offeredTurnItemId === null || !client || !sessionId) {
      return
    }
    const turnItemId = offeredTurnItemId
    setHeld({ sessionKey, attempt: { asked: turnItemId, failedOn: null } })
    void nativeChatInterruptedContinueAccepted(
      callAgentSession(client, 'agentSession.continueInterrupted', {
        sessionId,
        turnItemId
      })
    ).then((accepted) => {
      if (!accepted) {
        updateAttempt((current) => failNativeChatInterruptedContinue(current, turnItemId))
      }
    })
  }, [offeredTurnItemId, client, sessionId, sessionKey, updateAttempt])
  const dismissFailure = useCallback(
    () => updateAttempt((current) => ({ ...current, failedOn: null })),
    [updateAttempt]
  )
  const offeredAfterMove = cut?.cause === 'move' && cut.cameAlong === true
  return useMemo(
    () => ({
      continueAvailable,
      offeredTurnItemId,
      offeredAfterMove,
      continueNow,
      failed,
      dismissFailure
    }),
    [continueAvailable, offeredTurnItemId, offeredAfterMove, continueNow, failed, dismissFailure]
  )
}
