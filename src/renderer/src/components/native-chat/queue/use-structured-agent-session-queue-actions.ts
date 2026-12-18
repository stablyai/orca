import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useNativeChatViewGuardRef } from '../pane/ownership/native-chat-view-memory'
import { structuredSessionOperationId } from '../session/structured/writes/structured-agent-session-operation-id'
import { AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionQueuedMessage } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  QUEUE_BATCH_METHOD,
  queueBatchAttempt,
  queueBatchClientBlock,
  queueBatchOffer,
  type QueueBatchAttempt
} from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import type { QueuedMessageReorder } from './use-structured-agent-session-queued-reorder'
import type { useStructuredAgentSessionQueuedMessages } from './use-structured-agent-session-queued-messages'

export function useStructuredAgentSessionQueueBatch(
  args: Parameters<typeof useStructuredAgentSessionQueuedMessages>[0],
  {
    cards,
    reordered,
    editing,
    busy,
    run
  }: {
    cards: QueuedMessageCard[]
    reordered: { cards: QueuedMessageCard[]; reorder?: QueuedMessageReorder }
    editing: boolean
    busy: boolean
    run: (messageIds: string[], action: () => Promise<boolean>) => Promise<boolean>
  }
) {
  const { admit, capturePresentation, queuedMessages, batchCurrent } = args
  const cap = useStructuredAgentSessionHostCapabilityState(
    cards.length >= 2 ? args.editTransport.target : null,
    AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY
  )
  const batchBlock = queueBatchClientBlock({
    stopping: args.stopping,
    prompt: args.hasPendingPrompt,
    editing,
    working: args.isWorking || busy,
    unavailable:
      !batchCurrent ||
      !args.enabled ||
      reordered.reorder?.pending ||
      (reordered.cards !== cards &&
        reordered.cards.some((card, index) => cards[index]?.messageId !== card.messageId))
  })
  const batchShown = cap === 'supported' && cards.length >= 2
  const batchOffer = useMemo(
    () => (batchShown ? queueBatchOffer(queuedMessages, cards, batchBlock) : undefined),
    [batchShown, queuedMessages, cards, batchBlock]
  )
  const batchAttempt = useNativeChatViewGuardRef<QueueBatchAttempt | null>(
    'queue-batch-attempt',
    null
  )
  const sendAll = useCallback(async (): Promise<boolean> => {
    const batch = batchOffer?.batch
    if (!batch) {
      return false
    }
    return run(batch.messageIds, async () => {
      const action = admit()
      if (!action) {
        return false
      }
      const attempt = queueBatchAttempt(batch, batchAttempt.current, structuredSessionOperationId)
      const isCurrent = capturePresentation()
      const outcome = await action.write(
        QUEUE_BATCH_METHOD,
        QUEUE_BATCH_METHOD,
        { batch },
        attempt.operationId
      )
      batchAttempt.current =
        outcome.kind === 'done' ||
        (outcome.kind === 'not-done' &&
          (outcome.failure.kind === 'unconfirmed' ||
            (outcome.failure.kind === 'refused' &&
              outcome.failure.code === 'agent_session_operation_unknown')))
          ? attempt
          : null
      if (outcome.kind === 'not-done' && isCurrent()) {
        toast.error(outcome.notice)
      }
      return outcome.kind === 'done'
    })
  }, [admit, batchAttempt, batchOffer, capturePresentation, run])
  return batchOffer ? { block: batchOffer.block, send: sendAll } : undefined
}

export function useQueuedMessageIds(messages: readonly AgentSessionQueuedMessage[] | null) {
  return useMemo(() => (messages ?? []).map(({ messageId }) => messageId), [messages])
}
