import { useCallback, useMemo, useRef } from 'react'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuedMessagesSendAllResult
} from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import type { QueuedMessageCard } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import {
  QUEUE_BATCH_METHOD,
  queueBatchAttempt,
  queueBatchClientBlock,
  queueBatchOffer,
  type QueueBatchAttempt,
  type QueueBatchControl
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-queue-batch'
import type { MobileStructuredAgentMutate } from '../../agent-session/use-mobile-structured-agent-mutation'
import { structuredSessionOperationId } from '../../agent-session/structured-session-operation-id'

export function useMobileQueuedBatch({
  batchCapable,
  batchStopping,
  batchPromptOpen,
  batchWorking,
  current,
  editing,
  cards,
  queuedMessages,
  sessionKey,
  mutate,
  onSendError,
  resolved
}: {
  batchCapable?: boolean
  batchStopping?: boolean
  batchPromptOpen?: boolean
  batchWorking?: boolean
  current: boolean
  editing: boolean
  cards: readonly QueuedMessageCard[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  sessionKey: string
  mutate: MobileStructuredAgentMutate
  onSendError: (message: string) => void
  resolved: (accepted: boolean) => boolean
}): QueueBatchControl | undefined {
  const t = useMobileTranslation()
  const batchBlock = queueBatchClientBlock({
    stopping: batchStopping,
    prompt: batchPromptOpen,
    editing,
    working: batchWorking,
    current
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
    const result = await mutate<AgentSessionQueuedMessagesSendAllResult>(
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
            'chat.queuedMessages.sendAllUnconfirmed',
            'Send all could not be confirmed. Check the queue before trying again.'
          )
        )
      }
    }
    return resolved(result.status === 'accepted')
  }, [batchOffer, mutate, onSendError, resolved, sessionKey, t])
  return batchOffer ? { block: batchOffer.block, send: sendAll } : undefined
}
