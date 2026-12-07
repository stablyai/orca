import { useAppStore } from '@/store/index'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { openBotGroup } from '@/lib/bot-group-catalog'
import { openBotHomeTabById } from '@/lib/bot-catalog'
import { getHostKeyedBotSidebarEntries } from '@/components/bots/bot-sidebar-entry-keys'
import { arrangeBotSidebarEntries } from '../../../../shared/bots/bot-sidebar-view'
import { botSidebarHostShown } from '../../../../shared/bots/bot-sidebar-host-filter'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'

type BotNumberTarget = { kind: 'bot'; bot: Bot } | { kind: 'group'; group: BotGroup }

// The sidebar publishes the rows it draws, so digits address exactly what it shows; null means it isn't mounted.
let publishedTargets: readonly BotNumberTarget[] | null = null

export function setVisibleBotShortcutTargets(targets: readonly BotNumberTarget[] | null): void {
  publishedTargets = targets
}

/** The Bots section's rows in the order it draws them, computed when the sidebar isn't mounted. */
function computeOrderedTargets(): BotNumberTarget[] {
  const state = useAppStore.getState()
  const entries = getHostKeyedBotSidebarEntries(
    readBots(),
    readBotGroups(),
    selectFolderWorkspaces(state) ?? []
  ).filter((entry) =>
    botSidebarHostShown(
      entry.kind === 'bot' ? entry.bot.hostId : entry.group.hostId,
      state.botsVisibleHostIds
    )
  )
  // Unmounted, no activity is at hand, so only the view's order (manual/name/recent) is reproduced.
  return arrangeBotSidebarEntries(entries, state.botSidebarView, (entry) => ({
    needsYou: false,
    activityAt: entry.home.lastActivityAt,
    asleep: false
  })).map((entry) =>
    entry.kind === 'bot' ? { kind: 'bot', bot: entry.bot } : { kind: 'group', group: entry.group }
  )
}

/** The bot or group at `index` in the Bots section's current order, or null when there is none. */
export function resolveBotNumberShortcutTarget(index: number): BotNumberTarget | null {
  if (index < 0) {
    return null
  }
  const targets = publishedTargets ?? computeOrderedTargets()
  return targets[index] ?? null
}

/** Opens the row at `index`; false when there is no such row or it could not open. */
export async function activateBotNumberShortcut(index: number): Promise<boolean> {
  const target = resolveBotNumberShortcutTarget(index)
  if (!target) {
    return false
  }
  if (target.kind === 'group') {
    await openBotGroup(target.group)
    return true
  }
  return openBotHomeTabById({ hostId: target.bot.hostId, id: target.bot.id })
}
