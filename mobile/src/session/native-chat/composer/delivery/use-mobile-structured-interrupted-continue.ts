import { useCallback, useMemo, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import { latestNativeChatOrcaStopCut } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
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
import { AGENT_SESSION_RETRY_REJECTED_SEND_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  latestRejectedSendRetry,
  rejectedSendRetryFailure
} from '#shared/native-chat/transcript/continuation/native-chat-rejected-send-retry'
import type { AgentSessionWriteFailure } from '#shared/agent-session/failures/agent-session-write-failure'
import type { StructuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'

export type MobileStructuredInterruptedContinue = {
  continueAvailable: boolean
  offeredTurnItemId: string | null
  continueNow: () => void
  failed: boolean
  dismissFailure: () => void
  /** Retry of the newest message, whose agent never started: the card that offers it. */
  rejectedSendRetry: {
    cardId: string
    asking: boolean
    /** Answers why nothing was sent, or null once the host has the message. */
    retryNow: () => Promise<AgentSessionWriteFailure | null>
  } | null
}

/** Desktop's Retry on the newest message's failed start; the host proves it again before it sends. */
function useMobileRejectedSendRetry(
  {
    client,
    sessionId,
    sessionKey,
    hostSupport,
    submissions
  }: Pick<
    Parameters<typeof useMobileStructuredInterruptedContinue>[0],
    'client' | 'sessionId' | 'sessionKey' | 'hostSupport' | 'submissions'
  >,
  rows: readonly AgentJournalRenderItem[],
  isWorking: boolean
): MobileStructuredInterruptedContinue['rejectedSendRetry'] {
  const relayed = useRouteRelaysCapability(AGENT_SESSION_RETRY_REJECTED_SEND_RUNTIME_CAPABILITY)
  const supported = relayed && hostSupport?.retryRejectedSend === true
  const offered = useMemo(
    () => (supported && !isWorking ? latestRejectedSendRetry(rows, submissions) : null),
    [supported, isWorking, rows, submissions]
  )
  const clientMessageId = offered?.clientMessageId
  const askKey = clientMessageId && JSON.stringify([sessionKey, clientMessageId])
  const [asked, setAsked] = useState<{ key: string | undefined; superseded?: true } | null>(null)
  const own = asked?.key === askKey ? asked : null
  const asking = own !== null
  const cardId = own?.superseded ? undefined : offered?.cardId
  const retryNow = useCallback(async (): Promise<AgentSessionWriteFailure | null> => {
    if (clientMessageId === undefined || !client || !sessionId) {
      return null
    }
    setAsked({ key: askKey })
    const failure = await rejectedSendRetryFailure(
      callAgentSession(client, 'agentSession.retryRejectedSend', { sessionId, clientMessageId })
    )
    if (failure === 'superseded') {
      setAsked({ key: askKey, superseded: true })
      return null
    }
    if (failure) {
      setAsked((current) => (current?.key === askKey ? null : current))
    }
    return failure
  }, [client, sessionId, clientMessageId, askKey])
  return useMemo(
    () => (cardId === undefined ? null : { cardId, asking, retryNow }),
    [cardId, asking, retryNow]
  )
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
  const structureRows = rowsBesideStreamedText(items)
  const rejectedSendRetry = useMobileRejectedSendRetry(input, structureRows, isWorking)
  const cut = useMemo(
    () => latestNativeChatOrcaStopCut(structureRows, submissions, undefined, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  const { continueAvailable, offeredTurnItemId, offeredKey, failed } =
    nativeChatInterruptedContinueState({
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
    if (offeredTurnItemId === null || offeredKey === null || !client || !sessionId) {
      return
    }
    const turnItemId = offeredTurnItemId
    const askKey = offeredKey
    setHeld({ sessionKey, attempt: { asked: askKey, failedOn: null } })
    void nativeChatInterruptedContinueAccepted(
      callAgentSession(client, 'agentSession.continueInterrupted', {
        sessionId,
        turnItemId
      })
    ).then((accepted) => {
      if (!accepted) {
        updateAttempt((current) => failNativeChatInterruptedContinue(current, askKey))
      }
    })
  }, [offeredTurnItemId, offeredKey, client, sessionId, sessionKey, updateAttempt])
  const dismissFailure = useCallback(
    () => updateAttempt((current) => ({ ...current, failedOn: null })),
    [updateAttempt]
  )
  return useMemo(
    () => ({
      continueAvailable,
      offeredTurnItemId,
      continueNow,
      failed,
      dismissFailure,
      rejectedSendRetry
    }),
    [continueAvailable, offeredTurnItemId, continueNow, failed, dismissFailure, rejectedSendRetry]
  )
}
