// Bot fields only the host reads: saved with the bot, but never sent to a client, and never worth a bots notice.
import type { Bot } from '../../shared/bot-types'
import type { BotHostUpdates } from '../../shared/rpc-contract/bots-params'

const HOST_ONLY_BOT_FIELDS = new Set<string>([
  'itemIntentFence',
  'itemIntentFenceBy'
] satisfies (keyof Bot)[])

/** The bot as an RPC answer gives it to a client: without the read-state intent fences. */
export function botForClient<T extends Pick<Bot, 'itemIntentFence' | 'itemIntentFenceBy'>>(
  bot: T
): Omit<T, 'itemIntentFence' | 'itemIntentFenceBy'> {
  const { itemIntentFence: _fence, itemIntentFenceBy: _fences, ...visible } = bot
  return visible
}

/** An update that changes only host-only fields: saved without a bots notice, since no client lists them. */
export function isHostOnlyBotUpdate(updates: BotHostUpdates): boolean {
  const fields = Object.keys(updates)
  return fields.length > 0 && fields.every((field) => HOST_ONLY_BOT_FIELDS.has(field))
}
