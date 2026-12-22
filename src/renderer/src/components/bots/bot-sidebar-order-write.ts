import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import {
  isSharedBotHost,
  setSharedBotSidebarOrder
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

/** A disconnected server's rows keep their place; a drop doesn't write to them. */
export function botOrderWritable(target: BotSidebarSelectionEntry): boolean {
  const hostId = (target.kind === 'bot' ? target.bot : target.group).hostId
  return (
    (target.kind === 'bot' && isSharedBotHost(target.bot.hostId)) ||
    readBotHostState(hostId) === 'live'
  )
}

/** Saves a row's place on its host; null when the row is not writable or already holds it. */
export function writeBotOrder(
  target: BotSidebarSelectionEntry,
  order: number
): Promise<unknown> | null {
  const owner = target.kind === 'bot' ? target.bot : target.group
  if (!botOrderWritable(target) || owner.sidebarOrder === order) {
    return null
  }
  if (target.kind === 'bot' && isSharedBotHost(target.bot.hostId)) {
    return setSharedBotSidebarOrder(owner.hostId, order)
  }
  return target.kind === 'group'
    ? callBotRpc(target.group, 'bots.groups.reorder', {
        groupId: target.group.id,
        sidebarOrder: order
      })
    : updateBot(target.bot, { sidebarOrder: order })
}
