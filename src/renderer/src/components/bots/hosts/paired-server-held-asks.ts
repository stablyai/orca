import type { PairedServerAskCard } from '../../../../../shared/rpc-contract/paired-server-asks-params'

/** Whether a host's cards still hold message `messageId`: one card stands for every message waiting
 *  behind its server's prompt; an older host's card names only its own. */
export function isPairedServerAskHeld(
  cards: readonly PairedServerAskCard[],
  messageId: string
): boolean {
  return cards.some((card) => (card.waitingMessageIds ?? [card.messageId]).includes(messageId))
}
