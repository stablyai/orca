import { useMemo } from 'react'
import { useBotHomeWorkspaces, useBots } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { isBotHostDown } from '@/lib/bot-host-views'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import {
  botDashboardLane,
  type BotDashboardLane
} from '../../../../../shared/bots/bot-dashboard-lanes'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useBotPreviewFacts } from '../sidebar/rows/BotCollapsedPreview'
import { botSidebarEntryKey, getHostKeyedBotSidebarEntries } from '../hosts/bot-sidebar-entry-keys'
import { useBotHomeWorkers } from '../sidebar/ordering/use-bot-sidebar-arrangement'

export type BotDashboardFact = {
  key: string
  bot: Bot
  home: FolderWorkspace
  lane: BotDashboardLane
  unread: boolean
  /** Keys of the groups (rooms) the bot is a member of. */
  groupKeys: readonly string[]
}

/** One fact per bot, from the same status roll-up the Bots sidebar ranks and folds with. */
export function useBotDashboardFacts(): { facts: BotDashboardFact[]; groups: readonly BotGroup[] } {
  const bots = useBots()
  const groups = useBotGroups()
  const workspaces = useBotHomeWorkspaces(bots, groups)
  const rows = useMemo(
    () =>
      getHostKeyedBotSidebarEntries(bots, groups, workspaces).flatMap((entry) =>
        entry.kind === 'bot' ? [{ bot: entry.bot, home: entry.home }] : []
      ),
    [bots, groups, workspaces]
  )
  const homeWorkers = useBotHomeWorkers(rows)
  const workersByHostIdentity = useMemo(
    () =>
      new Map(
        rows.map(({ home }, index) => [getFolderWorkspaceHostIdentity(home), homeWorkers[index]!])
      ),
    [rows, homeWorkers]
  )
  const previewFacts = useBotPreviewFacts(rows, workersByHostIdentity)
  const facts = useMemo(() => {
    const groupKeysByBot = new Map<string, string[]>()
    for (const group of groups) {
      for (const member of group.members) {
        const key = botSidebarEntryKey({ hostId: group.hostId, id: member.botId })
        groupKeysByBot.set(key, [...(groupKeysByBot.get(key) ?? []), botSidebarEntryKey(group)])
      }
    }
    return previewFacts.map((fact) => {
      const key = botSidebarEntryKey(fact.bot)
      return {
        key,
        bot: fact.bot,
        home: fact.home,
        lane: botDashboardLane({
          ownerAsked: fact.ownerAsked,
          status: fact.status,
          paused: fact.paused,
          down: fact.hostDown !== null
        }),
        // A down host's cached unread mark is stale, as its row shows.
        unread: fact.unread && !isBotHostDown(fact.bot.hostId),
        groupKeys: groupKeysByBot.get(key) ?? []
      }
    })
  }, [previewFacts, groups])
  return { facts, groups }
}
