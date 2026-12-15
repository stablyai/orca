import { useCallback } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { refreshBotGroups } from '@/lib/bot-group-list'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  deleteBotSquad,
  linkBotSquadGroup,
  type BotSquad
} from '../../../../shared/bots/bot-squads'
import { botErrorMessage } from './bot-presentation'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

const pendingChatSquadIds = new Set<string>()

async function runOpenOrCreateSquadChat(params: {
  squad: BotSquad
  linkedGroup: BotGroup | null
  allBots: readonly Bot[]
  onOpenBot: () => void
  setBotSquads: (squads: BotSquad[]) => void
  t: ReturnType<typeof useTranslate>
}): Promise<void> {
  const { squad, linkedGroup, allBots, onOpenBot, setBotSquads, t } = params
  if (pendingChatSquadIds.has(squad.id)) {
    return
  }
  pendingChatSquadIds.add(squad.id)
  try {
    const liveSquad =
      useAppStore.getState().botSquads.find((entry) => entry.id === squad.id) ?? squad
    const existingGroupKey = liveSquad.groupKey ?? null

    if (
      linkedGroup &&
      (!existingGroupKey || botSidebarEntryKey(linkedGroup) === existingGroupKey)
    ) {
      await openBotGroup(linkedGroup)
      onOpenBot()
      return
    }

    // Never create a duplicate Squad Chat when a groupKey is already linked (even if cache is stale).
    if (existingGroupKey) {
      let resolved =
        readBotGroups().find((group) => botSidebarEntryKey(group) === existingGroupKey) ?? null
      if (!resolved) {
        await refreshBotGroups()
        resolved =
          readBotGroups().find((group) => botSidebarEntryKey(group) === existingGroupKey) ?? null
      }
      if (resolved) {
        await openBotGroup(resolved)
        onOpenBot()
        return
      }
      toast.error(
        t(
          'bots.squads.linkedChatUnavailable',
          'Could not load the linked Squad Chat for “{{name}}”. Check that its host is online or unlink it in Edit squad.',
          { name: liveSquad.name }
        )
      )
      return
    }

    // Resolve against the full unfiltered bot roster so paused bots are never silently omitted.
    const botByKey = new Map(allBots.map((bot) => [botSidebarEntryKey(bot), bot]))
    const resolvedMembers: Bot[] = []
    let unavailableCount = 0
    for (const memberKey of liveSquad.memberKeys) {
      const member = botByKey.get(memberKey)
      if (member) {
        resolvedMembers.push(member)
      } else {
        unavailableCount += 1
      }
    }
    if (unavailableCount > 0) {
      toast.error(
        t(
          'bots.squads.unavailableMembersChat',
          'Cannot start Squad Chat for “{{name}}” while {{count}} member bot(s) are unavailable. Reconnect their host or update squad members first.',
          { name: liveSquad.name, count: unavailableCount }
        )
      )
      return
    }
    if (resolvedMembers.length < 2) {
      toast.info(
        t(
          'bots.squads.chatNeedsTwoBots',
          'Add at least two bots to this squad before starting a Squad Chat.'
        )
      )
      return
    }
    const distinctHosts = new Set(resolvedMembers.map((bot) => bot.hostId))
    if (distinctHosts.size > 1) {
      // Group chats live on one host; refuse rather than silently dropping remote squad members.
      toast.error(
        t(
          'bots.squads.mixedHostChatUnsupported',
          'Squad Chat requires all members of “{{name}}” to be on the same host. Move bots from other hosts out of the squad or link an existing group chat.',
          { name: liveSquad.name }
        )
      )
      return
    }
    const targetHost = { hostId: resolvedMembers[0]!.hostId }
    const { group: created } = await callBotGroupRpc<{ group: BotGroup }>(
      targetHost,
      'bots.groups.create',
      {
        name: liveSquad.name,
        botIds: resolvedMembers.map((bot) => bot.id)
      }
    )
    const currentSquads = useAppStore.getState().botSquads
    setBotSquads(linkBotSquadGroup(currentSquads, liveSquad.id, botSidebarEntryKey(created)))
    await refreshBotGroups()
    await openBotGroup(created)
    onOpenBot()
  } catch (error) {
    toast.error(botErrorMessage(error))
  } finally {
    pendingChatSquadIds.delete(squad.id)
  }
}

/** Opens or creates a Squad's linked group chat, and deletes a Squad without losing its member bots. */
export function useBotSquadActions({ onOpenBot }: { onOpenBot: () => void }) {
  const t = useTranslate()
  const setBotSquads = appStoreActions.setBotSquads

  const openOrCreateSquadChat = useCallback(
    (squad: BotSquad, linkedGroup: BotGroup | null, allBots: readonly Bot[]) =>
      runOpenOrCreateSquadChat({ squad, linkedGroup, allBots, onOpenBot, setBotSquads, t }),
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
