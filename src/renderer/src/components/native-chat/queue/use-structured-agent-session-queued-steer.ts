import { useCallback } from 'react'
import {
  headSteerableQueuedMessageCard,
  queuedMessageCardSteers,
  type QueuedMessageCard
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

/** Derive targeted steer/Send-now actions for the head card and a specific just-queued card. */
export function useStructuredAgentSessionQueuedSteer(args: {
  enabled: boolean
  stopping: boolean
  steerOrder: readonly QueuedMessageCard[]
  waitingIds: ReadonlySet<string | undefined>
  editingMessageId: string | undefined
  inFlight: ReadonlyMap<string, unknown>
  readInFlight: () => ReadonlyMap<string, unknown>
  queueKey: string
  steer: (messageId: string) => Promise<void>
}): {
  mailLeads: boolean
  steerHead: (() => boolean) | undefined
  steerMessage: ((messageId: string) => boolean) | undefined
} {
  const {
    editingMessageId,
    enabled,
    inFlight,
    queueKey,
    readInFlight,
    steer,
    steerOrder,
    stopping,
    waitingIds
  } = args

  const mailLeads = steerOrder[0] !== undefined && waitingIds.has(steerOrder[0].messageId)
  const steerHead = useCallback((): boolean => {
    if (!enabled) {
      return false
    }
    const head = headSteerableQueuedMessageCard(steerOrder)
    if (!head || editingMessageId === head.messageId || readInFlight().has(head.messageId)) {
      return false
    }
    void steer(head.messageId)
    return true
  }, [editingMessageId, enabled, readInFlight, steerOrder, steer])

  const steerMessage = useCallback(
    (messageId: string): boolean => {
      if (!enabled || stopping) {
        return false
      }
      const card = steerOrder.find((candidate) => candidate.messageId === messageId)
      if (
        !card ||
        card.hold === 'sending' ||
        !queuedMessageCardSteers(card) ||
        card.waitsForAgent ||
        editingMessageId === card.messageId ||
        readInFlight().has(card.messageId) ||
        readInFlight().has(queueKey)
      ) {
        return false
      }
      void steer(card.messageId)
      return true
    },
    [editingMessageId, enabled, queueKey, readInFlight, steer, steerOrder, stopping]
  )

  const steerableHead = enabled ? headSteerableQueuedMessageCard(steerOrder) : null
  // The same checks as the press, read from rendered state, so the composer never offers a dead steer.
  const headSteers =
    steerableHead !== null &&
    editingMessageId !== steerableHead.messageId &&
    !inFlight.has(steerableHead.messageId)

  return {
    mailLeads,
    steerHead: headSteers ? steerHead : undefined,
    steerMessage: enabled ? steerMessage : undefined
  }
}
