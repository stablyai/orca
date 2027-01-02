import type { RuntimeBotsPart } from '../../../agent-session/runtime-bots-part'

/** A server's prompt came, went or moved: the agents' Needs you, Home and sidebar rows re-read.
 *  No ids: every agent's. */
export function notifyPairedServerCardsChanged(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'notifyBotsChanged'> } },
  botIds?: readonly string[]
): void {
  runtime.parts.bots.notifyBotsChanged({ kinds: ['chats', 'bot'], ...(botIds ? { botIds } : {}) })
}
