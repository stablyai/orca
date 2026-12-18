import { botPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import {
  botSidebarEntryKey,
  type getHostKeyedBotSidebarEntries,
  poppedOutBotEntryKeys
} from './bot-sidebar-entry-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useBotHomeWorkers, useBotSidebarArrangement } from './use-bot-sidebar-arrangement'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'

/** Hide sleeping bots keeps the open bot and any popped-out bot (it is open in another window, §4.1). */
function botSidebarAsleepIds(
  facts: ReturnType<typeof useBotPreviewFacts>,
  homeWorkersByHostIdentity: Parameters<typeof useBotPreviewFacts>[1],
  poppedOutEntryKeys: ReadonlySet<string>,
  activeWorkspaceId: string | null,
  botWorkspaceId: string | null
): Set<string> {
  const asleepIds = new Set<string>()
  for (const fact of facts) {
    const key = botSidebarEntryKey(fact.bot)
    const home = getFolderWorkspaceHostIdentity(fact.home)
    const active =
      botWorkspaceId === folderWorkspaceKey(fact.home.id) ||
      homeWorkersByHostIdentity.get(home)?.workers.some((w) => w.id === activeWorkspaceId)
    if (botPreviewSignal(fact) === null && !poppedOutEntryKeys.has(key) && !active) {
      asleepIds.add(key)
    }
  }
  return asleepIds
}

/** Home & worker statuses computed once and shared across sorting and the folded preview. */
export function useBotSidebarEntries(
  savedEntries: ReturnType<typeof getHostKeyedBotSidebarEntries>,
  {
    activeWorkspaceId,
    botWorkspaceId,
    tabScoped
  }: { activeWorkspaceId: string | null; botWorkspaceId: string | null; tabScoped: boolean }
) {
  const ownershipIndex = useWindowOwnershipIndex()
  const poppedOutEntryKeys = poppedOutBotEntryKeys(savedEntries, ownershipIndex)
  const savedHomeBots = savedEntries.map((entry) => ({
    home: entry.home,
    bot: entry.kind === 'bot' && !poppedOutEntryKeys.has(entry.id) ? entry.bot : null
  }))
  const homeWorkers = useBotHomeWorkers(savedHomeBots)
  const homeWorkersByHostIdentity = new Map(
    savedEntries.map(({ home }, i) => [getFolderWorkspaceHostIdentity(home), homeWorkers[i]!])
  )
  const savedRows = savedEntries.filter((e) => e.kind === 'bot')
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const sortSignals = new Map(savedFacts.map((f) => [botSidebarEntryKey(f.bot), f.sortSignal]))
  const asleepIds = botSidebarAsleepIds(
    savedFacts,
    homeWorkersByHostIdentity,
    poppedOutEntryKeys,
    activeWorkspaceId,
    botWorkspaceId
  )
  const entries = useBotSidebarArrangement(
    savedEntries,
    homeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped }
  )
  return { entries, savedFacts, homeWorkers }
}
