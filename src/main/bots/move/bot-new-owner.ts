// A bot that comes here as somebody else's than it was.
import { withBotLinkOwner } from '#shared/bot-link-owners'
import type { Bot } from '#shared/bot-types'
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import type { BotStore } from '../core/bot-controller-store'

/** Who had it is read beside what was typed there until now. Their `gh` is not this computer's. */
export function toNewOwner(bot: Bot, { account, taker }: BotMoveIdentity): Bot {
  if (!taker) {
    return bot
  }
  const old: NonNullable<Bot['pastOwners']>[number] = {
    accountId: account,
    name: taker.ownerName,
    until: Date.now(),
    gh: null
  }
  return {
    ...withBotLinkOwner(bot, taker.account),
    // Also of those before, who had it on that computer.
    pastOwners: [...(bot.pastOwners ?? []), old].map((each) => ({
      ...each,
      computer: each.computer ?? taker.computer
    }))
  }
}

/** Saved with the bot: it goes to work only once it is its new owner's in everything (bot-old-owner.ts). */
export function restForNewOwner(
  store: BotStore,
  { botId, account, taker }: BotMoveIdentity
): (() => void) | undefined {
  const { bots } = store.parts
  if (!taker) {
    return undefined
  }
  const { offerId, orgId, orgName, ownerName } = taker
  bots.saveBotOfferRow('botOldOwner', botId, {
    accountId: account,
    name: ownerName,
    orgId,
    orgName,
    to: taker.account,
    named: true,
    moveId: offerId,
    phase: 'given'
  })
  return () => bots.saveBotOfferRow('botOldOwner', botId)
}
