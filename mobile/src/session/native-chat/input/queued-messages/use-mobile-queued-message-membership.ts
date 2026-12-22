import { useCallback, useMemo } from 'react'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { queuePausedIds } from '../../../../../../src/shared/agent-session/view/queue-paused-ids'

export type MobileQueuedMessageMembership = {
  /** The host still holds this message as a card. */
  holds: (messageId: string) => boolean
  /** Those the queue's pause stops; the rest still run by themselves. */
  pausedIds: ReadonlySet<string>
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
  const pausedIds = useMemo(() => queuePausedIds(cards, messages, pause), [cards, messages, pause])
  return { holds, pausedIds }
}
