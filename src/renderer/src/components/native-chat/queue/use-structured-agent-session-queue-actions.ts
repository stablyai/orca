import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useNativeChatViewGuardRef } from '../pane/ownership/native-chat-view-memory'
import { structuredSessionOperationId } from '../session/structured/writes/structured-agent-session-operation-id'
import {
  AGENT_SESSION_QUEUE_BATCH_LIVE_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import {
  QUEUE_BATCH_METHOD,
  createQueueBatchOffer,
  queueBatchAttempt,
  queueBatchClientBlock,
  queueBatchLive,
  type QueueBatchAttempt
} from '#shared/agent-session/view/structured-agent-session-queue-batch'
import type { QueuedMessageCard } from '#shared/agent-session/view/structured-agent-session-queued-cards'
import type { QueuedMessageReorder } from './use-structured-agent-session-queued-reorder'
import { unconfirmedSendAwaitsHost } from './structured-agent-session-sending-queued-cards'
import type { useStructuredAgentSessionQueuedMessages } from './use-structured-agent-session-queued-messages'

export function useStructuredAgentSessionQueueBatch(
  args: Parameters<typeof useStructuredAgentSessionQueuedMessages>[0],
  {
    cards,
    reordered,
    editing,
    busy,
    run,
    stableMessages
  }: {
    cards: QueuedMessageCard[]
    /** The queue as of its card revision: a blocker-only publication keeps this identity. */
    stableMessages: readonly AgentSessionQueuedMessage[] | null
    reordered: { cards: QueuedMessageCard[]; reorder?: QueuedMessageReorder }
    editing: boolean
    busy: boolean
    run: (messageIds: string[], action: () => Promise<boolean>) => Promise<boolean>
  }
) {
  const { admit, capturePresentation, queuedMessages, batchCurrent } = args
  const capTarget = cards.length >= 2 ? args.editTransport.target : null
  const cap = useStructuredAgentSessionHostCapabilityState(
    capTarget,
    AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY
  )
  // Asked only of a batch host, from its cached status: an older host is never asked again.
  const liveCap = useStructuredAgentSessionHostCapabilityState(
    cap === 'supported' ? capTarget : null,
    AGENT_SESSION_QUEUE_BATCH_LIVE_RUNTIME_CAPABILITY,
    false,
    true
  )
  const live = queueBatchLive(liveCap === 'supported', args.turnId, args.queueSendsNext === true)
  const joinsTurn = live !== undefined
  const { sending, submissions } = args
  // A send whose outcome is unknown may already be in the running turn: wait rather than join it.
  const unconfirmed = useMemo(
    () => joinsTurn && unconfirmedSendAwaitsHost(sending ?? [], stableMessages, submissions),
    [joinsTurn, sending, stableMessages, submissions]
  )
  const batchBlock = queueBatchClientBlock({
    stopping: args.stopping,
    prompt: args.hasPendingPrompt,
    editing,
    working: (args.sendsWait && !joinsTurn) || busy || unconfirmed,
    unavailable:
      !batchCurrent ||
      !args.enabled ||
      reordered.reorder?.pending ||
      (reordered.cards !== cards &&
        reordered.cards.some((card, index) => cards[index]?.messageId !== card.messageId))
  })
  const batchShown = cap === 'supported' && cards.length >= 2
  const offer = useMemo(() => createQueueBatchOffer(), [])
  const batchOffer = batchShown ? offer(queuedMessages, cards, batchBlock, live) : offer.clear()
  const batchAttempt = useNativeChatViewGuardRef<QueueBatchAttempt | null>(
    'queue-batch-attempt',
    null
  )
  const sendAll = useCallback(async (): Promise<boolean> => {
    // Built here, never in render: a disabled control must not allocate its payload.
    const batch = busy ? undefined : batchOffer?.buildBatch?.()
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
  }, [admit, batchAttempt, batchOffer, busy, capturePresentation, run])
  const backgroundBlocked =
    args.backgroundMonitoring === true &&
    batchOffer?.block === 'unavailable' &&
    args.enabled &&
    !reordered.reorder?.pending &&
    reordered.cards === cards
  return batchOffer
    ? {
        block: batchOffer.block,
        ...(backgroundBlocked ? { backgroundBlocked: true } : {}),
        send: sendAll
      }
    : undefined
}

export function useQueuedMessageIds(messages: readonly AgentSessionQueuedMessage[] | null) {
  return useMemo(() => (messages ?? []).map(({ messageId }) => messageId), [messages])
}
