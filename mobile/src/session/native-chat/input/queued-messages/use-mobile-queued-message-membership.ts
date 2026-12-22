import { useCallback } from 'react'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { queuePauseHoldsMessage } from '../../../../../../src/shared/agent-session/view/queue-pause-holds-message'

export type MobileQueuedMessageMembership = {
  /** The host still holds this message as a card. */
  holds: (messageId: string) => boolean
  /** The queue's pause holds it; false for one that will still run by itself. */
  pauseHolds: (messageId: string) => boolean
}

export function useMobileQueuedMessageMembership(
  cards: readonly { messageId: string }[],
  messages: readonly AgentSessionQueuedMessage[] | null,
  pause: AgentSessionQueuePause | null
): MobileQueuedMessageMembership {
  const holds = useCallback(
    (messageId: string) => cards.some((card) => card.messageId === messageId),
    [cards]
  )
  const pauseHolds = useCallback(
    (messageId: string) => queuePauseHoldsMessage(messages, pause, messageId),
    [messages, pause]
  )
  return { holds, pauseHolds }
}
