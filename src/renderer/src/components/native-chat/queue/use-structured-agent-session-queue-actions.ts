import { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { runWithFinally } from '@/lib/run-with-finally'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  useNativeChatViewGuard,
  useNativeChatViewGuardRef
} from '../pane/ownership/native-chat-view-memory'
import { structuredSessionOperationId } from '../session/structured/writes/structured-agent-session-operation-id'
import type {
  AdmitStructuredAgentSessionAction,
  CaptureStructuredAgentSessionPresentation
} from '../session/structured/writes/use-structured-agent-session-mutate'
import { AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuedMessagesSendAllResult
} from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  QUEUE_BATCH_METHOD,
  queueBatchAttempt,
  queueBatchClientBlock,
  queueBatchOffer,
  type QueueBatchAttempt
} from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import type { QueuedMessageReorder } from './use-structured-agent-session-queued-reorder'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type QueuedMessagesPendingAction = 'send' | 'delete' | 'resume' | 'clear' | 'sendAll'

// Message IDs never contain NUL. Whole-queue actions share this key.
export const QUEUE_KEY = '\u0000queue'
const NONE_IN_FLIGHT: ReadonlyMap<string, QueuedMessagesPendingAction> = new Map()

export function useStructuredAgentSessionQueueActions({
  target,
  allCards,
  cards,
  reordered,
  queuedMessages,
  batchCapable,
  batchCurrent,
  batchWorking,
  hasPendingPrompt,
  isWorking,
  stopping,
  editing,
  admit,
  capturePresentation
}: {
  target: RuntimeClientTarget
  allCards: QueuedMessageCard[]
  cards: QueuedMessageCard[]
  reordered: { cards: QueuedMessageCard[]; reorder?: QueuedMessageReorder }
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  batchCapable?: boolean
  batchCurrent?: boolean
  batchWorking?: boolean
  hasPendingPrompt: boolean
  isWorking: boolean
  stopping: boolean
  editing: boolean
  admit: AdmitStructuredAgentSessionAction
  capturePresentation: CaptureStructuredAgentSessionPresentation
}) {
  // Kept with the chat tab: a view released mid-request returns still excluding what that request holds.
  // Read synchronously, so same-frame double clicks and chords are refused before disabled state renders.
  const [inFlight, setInFlight, readInFlight] = useNativeChatViewGuard(
    'queue-in-flight',
    NONE_IN_FLIGHT
  )
  const run = useCallback(
    async <T>(
      keys: readonly string[],
      pending: QueuedMessagesPendingAction,
      action: () => Promise<T>
    ): Promise<T | false> => {
      const held = readInFlight()
      if (keys.some((key) => held.has(key))) {
        return false
      }
      setInFlight((current) => new Map([...current, ...keys.map((key) => [key, pending] as const)]))
      return await runWithFinally(action, () => {
        const completed = new Set(keys)
        setInFlight((current) => {
          const next = new Map([...current].filter(([key]) => !completed.has(key)))
          return next.size === 0 ? NONE_IN_FLIGHT : next
        })
      })
    },
    [readInFlight, setInFlight]
  )

  const clearCapable = !allCards.some(
    (card) => card.hold === 'sending' || inFlight.has(card.messageId)
  )
  const queuePending = inFlight.get(QUEUE_KEY) ?? null
  const cap = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_QUEUE_BATCH_RUNTIME_CAPABILITY
  )
  const batchBlock = queueBatchClientBlock({
    stopping,
    prompt: hasPendingPrompt,
    editing,
    working: isWorking || batchWorking || !clearCapable || queuePending !== null,
    current:
      batchCurrent === true &&
      !reordered.reorder?.pending &&
      (reordered.cards === cards ||
        !reordered.cards.some((card, index) => cards[index]?.messageId !== card.messageId))
  })
  const batchShown = (batchCapable ?? cap) && cards.length >= 2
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
    if (!batch || readInFlight().size > 0) {
      return false
    }
    return run([QUEUE_KEY, ...batch.messageIds], 'sendAll', async () => {
      const action = admit()
      if (!action) {
        return false
      }
      const attempt = queueBatchAttempt(batch, batchAttempt.current, structuredSessionOperationId)
      const isCurrent = capturePresentation()
      const outcome = await action.write<AgentSessionQueuedMessagesSendAllResult>(
        QUEUE_BATCH_METHOD,
        QUEUE_BATCH_METHOD,
        { batch },
        attempt.operationId
      )
      // Retry an unconfirmed reply with the same operation while the published snapshot still matches.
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
  }, [admit, batchAttempt, batchOffer, capturePresentation, readInFlight, run])
  return {
    inFlight,
    readInFlight,
    run,
    clearCapable,
    queuePending,
    sendAll: batchOffer ? { block: batchOffer.block, send: sendAll } : undefined
  }
}

export function useQueuedMessageIds(messages: readonly AgentSessionQueuedMessage[] | null) {
  return useMemo(() => (messages ?? []).map(({ messageId }) => messageId), [messages])
}
