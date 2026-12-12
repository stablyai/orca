import type { Bot } from '../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { requestBotItemsList } from '@/components/bots/items/bot-item-open'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { openBotHome, readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { getWorktreeVisitKey } from '@/lib/workspace/activation/worktree-visit-recency'
import { useAppStore } from '@/store'

function botItemsShortcut(focusFirst: boolean): (() => void) | null {
  if (!readBotsEnabled()) {
    return null
  }
  const state = useAppStore.getState()
  const bots = readBots()
  const onWorkspace = bots.filter((bot) =>
    findBotByWorkspace(
      [bot],
      state.activeWorktreeId,
      state.activeWorkspaceExecutionHostId ?? undefined
    )
  )
  const current = onWorkspace.length === 1 ? onWorkspace[0] : undefined
  if (current) {
    return () => {
      useAppStore.getState().setActiveView('terminal')
      requestBotItemsList(current, focusFirst)
    }
  }

  const homeCounts = new Map<string, number>()
  for (const bot of bots) {
    homeCounts.set(bot.folderWorkspaceId, (homeCounts.get(bot.folderWorkspaceId) ?? 0) + 1)
  }
  let recent: Bot | undefined
  let newest = 0
  for (const bot of bots) {
    const workspace = folderWorkspaceKey(bot.folderWorkspaceId)
    const visits = state.lastVisitedAtByWorktreeId
    const legacy = homeCounts.get(bot.folderWorkspaceId) === 1 ? visits[workspace] : undefined
    const visited = visits[getWorktreeVisitKey(workspace, bot.hostId)] ?? legacy ?? 0
    if (visited > newest && state.getKnownWorktreeById(workspace, bot.hostId)) {
      recent = bot
      newest = visited
    }
  }
  if (!recent) {
    return null
  }
  const bot = recent
  return () => {
    if (openBotHome(bot)) {
      requestBotItemsList(bot, focusFirst)
    }
  }
}

const BOT_ITEMS_ACTIONS = ['botItem.openList', 'botItem.focusList'] as const

export function botItemsShortcutHandlers(
  claim: (action: (typeof BOT_ITEMS_ACTIONS)[number], open: () => void) => boolean
) {
  return BOT_ITEMS_ACTIONS.map(
    (action) =>
      [
        action,
        () => {
          const open = botItemsShortcut(action === 'botItem.focusList')
          return open
            ? claim(action, () => {
                void leaveSettingsThen(() => useAppStore.getState().activeView === 'settings', open)
              })
            : false
        }
      ] as const
  )
}
