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
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { botErrorMessage } from './bot-presentation'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

/** Opens or creates a Squad's linked group chat, and deletes a Squad without losing its member bots. */
export function useBotSquadActions({
  onOpenBot,
  onFallbackCreateGroup
}: {
  onOpenBot: () => void
  onFallbackCreateGroup: () => void
}) {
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
      const localMembers = members.filter((bot) => bot.hostId === LOCAL_EXECUTION_HOST_ID)
      const sameHost = members.length >= 2 && new Set(members.map((bot) => bot.hostId)).size === 1
      const targetHost: { hostId: ExecutionHostId } | null = sameHost
        ? { hostId: members[0]!.hostId }
        : localMembers.length > 0
          ? { hostId: LOCAL_EXECUTION_HOST_ID }
          : null
      if (!targetHost || members.length < 2) {
        toast.info(
          t(
            'bots.squads.chatNeedsTwoBots',
            'Add at least two bots to this squad before starting a Squad Chat.'
          )
        )
        return
      }
      const hostBots = members.filter((bot) => bot.hostId === targetHost.hostId)
      if (hostBots.length < 2) {
        onFallbackCreateGroup()
        return
      }
      try {
        const { group: created } = await callBotGroupRpc<{ group: BotGroup }>(
          targetHost,
          'bots.groups.create',
          {
            name: squad.name,
            botIds: hostBots.map((bot) => bot.id)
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
    [onFallbackCreateGroup, onOpenBot, setBotSquads, t]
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
