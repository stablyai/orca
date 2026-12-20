import { toast } from 'sonner'
import { setBotPinnedAt } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { callBotRpc } from '@/lib/bot-hosts'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { BOTS_SIDEBAR_PIN_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botErrorMessage } from './bot-presentation'

/** Pin or Unpin a Bots row: pinned rows lead the list whatever the sort. */
export type BotSidebarRowPin = { pinned: boolean; onToggle: () => void }

/** A bot's pin, saved on its record as its place is; none for a teammate's agent (its record is its
 *  owner's) or on a host too old to keep one. */
export function useBotRowPin(bot: Bot): BotSidebarRowPin | undefined {
  const shared = useSharedBotHostOf(bot.hostId) !== null
  const takesPin = useBotHostHas(bot.hostId, BOTS_SIDEBAR_PIN_RUNTIME_CAPABILITY)
  return shared || !takesPin
    ? undefined
    : {
        pinned: bot.pinnedAt !== undefined,
        onToggle: () =>
          void setBotPinnedAt(bot, bot.pinnedAt === undefined ? Date.now() : null).catch(
            (error: unknown) => toast.error(botErrorMessage(error))
          )
      }
}

/** A group's pin, kept beside its record as its place is; none on a host too old to keep one. */
export function useBotGroupRowPin(group: BotGroup): BotSidebarRowPin | undefined {
  const takesPin = useBotHostHas(group.hostId, BOTS_SIDEBAR_PIN_RUNTIME_CAPABILITY)
  return takesPin
    ? {
        pinned: group.pinnedAt !== undefined,
        onToggle: () =>
          void callBotRpc(group, 'bots.groups.reorder', {
            groupId: group.id,
            pinnedAt: group.pinnedAt === undefined ? Date.now() : null
          }).catch((error: unknown) => toast.error(botErrorMessage(error)))
      }
    : undefined
}
