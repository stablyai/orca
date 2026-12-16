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
  if (!hosts.size) {
    throw new OwnerLookupUnavailable()
  }
  return Promise.any(
    [...hosts].map(async (hostId) => {
      const page = await callBotRpc<BotItemShow>({ hostId }, 'bots.items.owner.show', {
        item: uid,
        newest: true
      })
      if (page.item.uid !== uid || !page.item.owner.botId) {
        throw new OwnerLookupUnavailable()
      }
      const bot = members.find((bot) => bot.hostId === hostId && bot.id === page.item.owner.botId)
      if (!bot) {
        throw new MissingMember()
      }
      return { bot, ...page }
    })
  ).catch((error: AggregateError) => {
    const failures = error.errors.filter(
      (reason) =>
        !(reason instanceof MissingMember) &&
        !(reason instanceof RuntimeRpcCallError && reason.code === 'not_found')
    )
    if (failures.length) {
      throw failures[0]
    }
    return null
  })
}

class MissingMember extends Error {}
class OwnerLookupUnavailable extends Error {}
