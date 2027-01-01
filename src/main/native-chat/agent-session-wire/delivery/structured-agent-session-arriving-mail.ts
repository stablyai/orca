import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import { queuedMessageIsWaitingAgentMail } from '#shared/agent-session/view/structured-agent-session-waiting-agent-mail'

/** The drain's look at a queue: 'withheld' once a publication left mail out, 'missed' once it must be shown. */
const looks = new WeakMap<object, 'pending' | 'withheld' | 'missed'>()

export function startQueueLook(journal: object): void {
  looks.set(journal, looks.get(journal) ?? 'pending')
}

/** True when mail left out until now has to be published as waiting. */
export function endQueueLook(journal: object): boolean {
  const look = looks.get(journal)
  if (look === 'withheld') {
    looks.set(journal, 'missed')
  } else if (look === 'pending') {
    looks.delete(journal)
  }
  return look === 'withheld'
}

/** Leaves out another agent's new mail until the drain has looked once, so mail taken at once is
 *  drawn only where it was taken. Mail once published stays, and with no look pending all shows. */
export function withoutArrivingAgentMail(
  journal: object,
  cards: AgentSessionQueuedMessage[],
  published: readonly AgentSessionQueuedMessage[] | undefined
): AgentSessionQueuedMessage[] {
  const look = looks.get(journal)
  if (!look || look === 'missed' || !published) {
    looks.delete(journal)
    return cards
  }
  if (cards === published) {
    return cards
  }
  const known = new Set(published.map((card) => card.messageId))
  const kept = cards.filter(
    (card) => known.has(card.messageId) || !queuedMessageIsWaitingAgentMail(card)
  )
  if (kept.length === cards.length) {
    return cards
  }
  looks.set(journal, 'withheld')
  return kept
}
