import { useCallback } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { refreshBotGroups } from '@/lib/bot-group-list'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  deleteBotSquad,
  linkBotSquadGroup,
  type BotSquad
} from '../../../../shared/bots/bot-squads'
import { botErrorMessage } from './bot-presentation'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

/** Opens or creates a Squad's linked group chat, and deletes a Squad without losing its member bots. */
export function useBotSquadActions({ onOpenBot }: { onOpenBot: () => void }) {
  const t = useTranslate()
  const setBotSquads = useAppStore((s) => s.setBotSquads)

  const openOrCreateSquadChat = useCallback(
    async (squad: BotSquad, linkedGroup: BotGroup | null, members: readonly Bot[]) => {
      if (linkedGroup) {
        try {
          await openBotGroup(linkedGroup)
          onOpenBot()
        } catch (error) {
          toast.error(botErrorMessage(error))
        }
        return
      }
      if (members.length < 2) {
        toast.info(
          t(
            'bots.squads.chatNeedsTwoBots',
            'Add at least two bots to this squad before starting a Squad Chat.'
          )
        )
        return
      }
      const distinctHosts = new Set(members.map((bot) => bot.hostId))
      if (distinctHosts.size > 1) {
        // Group chats live on one host; refuse rather than silently dropping remote squad members.
        toast.error(
          t(
            'bots.squads.mixedHostChatUnsupported',
            'Squad Chat requires all members of “{{name}}” to be on the same host. Move bots from other hosts out of the squad or link an existing group chat.',
            { name: squad.name }
          )
        )
        return
      }
      const targetHost = { hostId: members[0]!.hostId }
      try {
        const { group: created } = await callBotGroupRpc<{ group: BotGroup }>(
          targetHost,
          'bots.groups.create',
          {
            name: squad.name,
            botIds: members.map((bot) => bot.id)
          }
        )
        const currentSquads = useAppStore.getState().botSquads
        setBotSquads(linkBotSquadGroup(currentSquads, squad.id, botSidebarEntryKey(created)))
        await refreshBotGroups()
        await openBotGroup(created)
        onOpenBot()
      } catch (error) {
        toast.error(botErrorMessage(error))
      }
    },
    [onOpenBot, setBotSquads, t]
  )

  const removeSquad = useCallback(
    (squad: BotSquad) => {
      setBotSquads(deleteBotSquad(useAppStore.getState().botSquads, squad.id))
      toast.success(
        t('bots.squads.deletedToast', 'Deleted “{{name}}”. Member bots moved to top level.', {
          name: squad.name
        })
      )
    },
    [setBotSquads, t]
  )

  return { openOrCreateSquadChat, removeSquad }
}
