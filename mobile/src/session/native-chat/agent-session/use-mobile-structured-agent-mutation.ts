import { useCallback, useMemo, useRef } from 'react'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import type { StructuredAgentSessionState } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  requestStructuredAgentSessionMutation,
  type StructuredAgentSessionMutationResult
} from './mobile-structured-agent-session-rpc'

import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { QueuedMessageCard } from '../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import {
  QUEUE_BATCH_METHOD,
  queueBatchAttempt,
  queueBatchClientBlock,
  queueBatchOffer,
  type QueueBatchAttempt,
  type QueueBatchControl
} from '../../../../../src/shared/agent-session/view/structured-agent-session-queue-batch'
import { structuredSessionOperationId } from './structured-session-operation-id'
import type { useMobileStructuredQueuedMessageControls } from '../input/queued-messages/use-mobile-structured-queued-message-controls'

export type MobileStructuredAgentMutate = <TValue>(
  method: string,
  fingerprintMethod: string,
  fields: Record<string, unknown>,
  shouldReportError?: () => boolean,
  clientOperationId?: string
) => Promise<StructuredAgentSessionMutationResult<TValue>>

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
    async <TValue>(
      method: string,
      fingerprintMethod: string,
      fields: Record<string, unknown>,
      shouldReportError?: () => boolean,
      clientOperationId?: string
    ): Promise<StructuredAgentSessionMutationResult<TValue>> => {
      const current = stateRef.current
      if (!client || !sessionId || !enabled || current.fence === null) {
        return { status: 'rejected' }
      }
      const targetFence = current.fence
      const result = await requestStructuredAgentSessionMutation<TValue>({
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
  const {
    batchCapable,
    batchStopping,
    batchPromptOpen,
    batchWorking,
    queuedMessages,
    sessionKey,
    mutate,
    onSendError
  } = args
  const t = useMobileTranslation()
  const batchBlock = queueBatchClientBlock({
    stopping: batchStopping,
    prompt: batchPromptOpen,
    editing,
    working: batchWorking,
    unavailable: !current
  })
  const batchShown = batchCapable === true && cards.length >= 2
  const batchOffer = useMemo(
    () => (batchShown ? queueBatchOffer(queuedMessages, cards, batchBlock) : undefined),
    [batchShown, queuedMessages, cards, batchBlock]
  )
  const attemptRef = useRef<{ sessionKey: string; attempt: QueueBatchAttempt } | null>(null)
  const sendAll = useCallback(async (): Promise<boolean> => {
    const batch = batchOffer?.batch
    if (!batch) {
      return false
    }
    const previous = attemptRef.current
    const attempt = queueBatchAttempt(
      batch,
      previous?.sessionKey === sessionKey ? previous.attempt : null,
      structuredSessionOperationId
    )
    const current = { sessionKey, attempt }
    attemptRef.current = current
    const result = await mutate(
      QUEUE_BATCH_METHOD,
      QUEUE_BATCH_METHOD,
      { batch },
      undefined,
      attempt.operationId
    )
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
  }, [batchOffer, mutate, onSendError, resolved, sessionKey, t])
  return batchOffer ? { block: batchOffer.block, send: sendAll } : undefined
}
