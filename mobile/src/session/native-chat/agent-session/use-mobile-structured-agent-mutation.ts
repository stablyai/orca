import { useCallback, useMemo, useRef } from 'react'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import type { StructuredAgentSessionState } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type {
  StructuredAgentSessionWriteMethod,
  StructuredAgentSessionWriteValue
} from '../../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-write-method'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  requestStructuredAgentSessionMutation,
  type MobileAgentSessionWriteFields,
  type StructuredAgentSessionMutationResult
} from './mobile-structured-agent-session-rpc'

import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { QueuedMessageCard } from '../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import {
  QUEUE_BATCH_METHOD,
  createQueueBatchOffer,
  queueBatchAttempt,
  queueBatchClientBlock,
  queueBatchLive,
  type QueueBatchAttempt,
  type QueueBatchControl
} from '../../../../../src/shared/agent-session/view/structured-agent-session-queue-batch'
import { structuredSessionOperationId } from './structured-session-operation-id'
import type { useMobileStructuredQueuedMessageControls } from '../input/queued-messages/use-mobile-structured-queued-message-controls'

export type MobileStructuredAgentMutate = <Method extends StructuredAgentSessionWriteMethod>(
  method: Method,
  fingerprintMethod: string,
  fields: MobileAgentSessionWriteFields<Method>,
  shouldReportError?: () => boolean,
  clientOperationId?: string
) => Promise<StructuredAgentSessionMutationResult<StructuredAgentSessionWriteValue<Method>>>

export function useMobileStructuredAgentMutate(args: {
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  stateRef: { readonly current: StructuredAgentSessionState }
  onSendError: (message: string) => void
  agentName?: string
}): MobileStructuredAgentMutate {
  const { agentName, client, enabled, onSendError, sessionId, stateRef } = args
  // A refusal only a newer Orca fixes names the chat's computer.
  const hostUpdate = useHostUpdateToast().message
  return useCallback(
    async <Method extends StructuredAgentSessionWriteMethod>(
      method: Method,
      fingerprintMethod: string,
      fields: MobileAgentSessionWriteFields<Method>,
      shouldReportError?: () => boolean,
      clientOperationId?: string
    ): Promise<StructuredAgentSessionMutationResult<StructuredAgentSessionWriteValue<Method>>> => {
      const current = stateRef.current
      if (!client || !sessionId || !enabled || current.fence === null) {
        return { status: 'rejected' }
      }
      const targetFence = current.fence
      const result = await requestStructuredAgentSessionMutation({
        client,
        method,
        fingerprintMethod,
        sessionId,
        expectedRuntimeFence: targetFence,
        fields,
        ...(clientOperationId ? { clientOperationId } : {}),
        hostUpdate,
        ...(agentName ? { agentName } : {})
      })
      if (result.status === 'accepted') {
        return {
          status: 'accepted',
          value: result.value,
          sameFence: stateRef.current.fence === targetFence
        }
      }
      if (result.status === 'unknown') {
        return result
      }
      if (shouldReportError?.() !== false) {
        onSendError(result.message)
      }
      return { status: 'rejected', failure: result.failure }
    },
    [agentName, client, enabled, hostUpdate, onSendError, sessionId, stateRef]
  )
}

/** The running turn Send all may join on a host that takes it, and this phone's own sends. */
export type MobileQueuedBatchTurn = {
  turnId: string | null
  queueSendsNext: boolean
  sendsOut: { sending: () => boolean }
  sends: { unconfirmed: boolean; hasUnconfirmed: (sessionKey: string) => boolean }
}

export function useMobileQueuedBatch(
  args: Parameters<typeof useMobileStructuredQueuedMessageControls>[0],
  {
    current,
    editing,
    cards,
    resolved
  }: {
    current: boolean
    editing: boolean
    cards: readonly QueuedMessageCard[]
    resolved: (accepted: boolean) => boolean
  }
): QueueBatchControl | undefined {
  const { queuedMessages, sessionKey, mutate, onSendError } = args
  const t = useMobileTranslation()
  const turn = args.batchTurn
  const sendsOut = turn?.sendsOut
  const hasUnconfirmed = turn?.sends.hasUnconfirmed
  const live = queueBatchLive(
    args.batchLiveCapable === true,
    turn?.turnId,
    turn?.queueSendsNext === true
  )
  const joinsTurn = live !== undefined
  const sending = sendsOut?.sending() === true
  const batchBlock = queueBatchClientBlock({
    stopping: args.batchStopping,
    prompt: args.batchPromptOpen,
    editing,
    // A send in flight or with an unknown outcome may already be in the running turn: wait rather than join it.
    working:
      (args.batchWorking === true && !joinsTurn) || sending || turn?.sends.unconfirmed === true,
    unavailable: !current
  })
  const batchShown = args.batchCapable === true && cards.length >= 2
  const offer = useMemo(() => createQueueBatchOffer(), [])
  // Below two cards, or on another chat without a batch, the last queue is let go.
  const batchOffer = batchShown ? offer(queuedMessages, cards, batchBlock, live) : offer.clear()
  const attemptRef = useRef<{ sessionKey: string; attempt: QueueBatchAttempt } | null>(null)
  const sendAll = useCallback(async (): Promise<boolean> => {
    // Built here, never in render: a disabled control must not allocate its payload.
    const batch =
      sendsOut?.sending() === true || hasUnconfirmed?.(sessionKey) === true
        ? undefined
        : batchOffer?.buildBatch?.()
    if (!batch) {
      return false
    }
    const previous = attemptRef.current
    const priorAttempt = previous?.sessionKey === sessionKey ? previous.attempt : null
    const attempt = queueBatchAttempt(batch, priorAttempt, structuredSessionOperationId)
    const current = { sessionKey, attempt }
    attemptRef.current = current
    const method = QUEUE_BATCH_METHOD
    const result = await mutate(method, method, { batch }, undefined, attempt.operationId)
    if (attemptRef.current === current) {
      if (result.status === 'rejected') {
        attemptRef.current = null
      } else if (result.status === 'unknown') {
        onSendError(
          t(
            'session.writeNotice.outcomeUnknown',
            "Orca couldn't confirm what happened. Check the chat."
          )
        )
      }
    }
    return resolved(result.status === 'accepted')
  }, [batchOffer, hasUnconfirmed, mutate, onSendError, resolved, sendsOut, sessionKey, t])
  return batchOffer ? { block: batchOffer.block, send: sendAll } : undefined
}
