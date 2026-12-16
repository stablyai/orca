import { callBotRpc } from '@/lib/bot-hosts'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../shared/bot-types'
import type { BotItemShow } from './items/use-bot-items'
import type { OwnedItem } from './bot-group-item-merge'

export type BotItemViewGroup = {
  members: readonly Bot[]
  onResolved: (owner: OwnedItem) => void
}

/** A bot-scoped miss can mean reassignment. Ask each host once, without waiting on slow peers after a hit. */
export async function findGroupItemOwner(
  members: readonly Bot[],
  uid: string
): Promise<(BotItemShow & { bot: Bot }) | null> {
  const hosts = new Set(members.map((bot) => bot.hostId))
  return Promise.any(
    [...hosts].map(async (hostId) => {
      const page = await callBotRpc<BotItemShow>({ hostId }, 'bots.items.owner.show', {
        item: uid,
        newest: true
      })
      const bot = members.find((bot) => bot.hostId === hostId && bot.id === page?.item.owner.botId)
      if (!bot || page.item.uid !== uid) {
        throw new MissingMember()
      }
      return { bot, ...page }
    })
  ).catch((error: AggregateError) => {
    const failure = error.errors.find(
      (reason) =>
        !(reason instanceof MissingMember) &&
        !(reason instanceof RuntimeRpcCallError && reason.code === 'not_found')
    )
    if (failure) {
      throw failure
    }
    return null
  })
}

class MissingMember extends Error {}
