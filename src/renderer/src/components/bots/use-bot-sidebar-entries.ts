import { useMemo } from 'react'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import {
  botSidebarEntryKey,
  poppedOutBotEntryKeys,
  type getHostKeyedBotSidebarEntries
} from './bot-sidebar-entry-keys'
import {
  useBotHomeWorkers,
  useBotSidebarArrangement,
  useBotSidebarAsleepIds,
  useBotSidebarSortSignals
} from './use-bot-sidebar-arrangement'

export function useBotSidebarEntries(
  savedEntries: ReturnType<typeof getHostKeyedBotSidebarEntries>,
  activeWorkspaceId: string | null,
  activeBotMatchWorkspaceId: string | null,
  tabScoped: boolean
) {
  const ownershipIndex = useWindowOwnershipIndex()
  const poppedOutEntryKeys = useMemo(
    () => poppedOutBotEntryKeys(savedEntries, ownershipIndex),
    [savedEntries, ownershipIndex]
  )
  const savedHomes = useMemo(
    () =>
      savedEntries.map((entry) => ({
        home: entry.home,
        bot: entry.kind === 'bot' && !poppedOutEntryKeys.has(entry.id) ? entry.bot : null
      })),
    [savedEntries, poppedOutEntryKeys]
  )
  const savedHomeWorkers = useBotHomeWorkers(savedHomes)
  const homeWorkersByHostIdentity = useMemo(
    () =>
      new Map(
        savedEntries.map(({ home }, index) => [
          getFolderWorkspaceHostIdentity(home),
          savedHomeWorkers[index]!
        ])
      ),
    [savedEntries, savedHomeWorkers]
  )
  const savedRows = useMemo(
    () => savedEntries.flatMap((entry) => (entry.kind === 'bot' ? [entry] : [])),
    [savedEntries]
  )
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const sortSignals = useBotSidebarSortSignals(savedFacts)
  const asleepIds = useBotSidebarAsleepIds(
    savedFacts,
    activeWorkspaceId,
    activeBotMatchWorkspaceId,
    homeWorkersByHostIdentity,
    poppedOutEntryKeys
  )
  const entries = useBotSidebarArrangement(
    savedEntries,
    savedHomeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    {
      ignoreFilters: tabScoped
    }
  )
  const facts = useMemo(() => {
    const factById = new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact]))
    return entries.flatMap((entry) => factById.get(entry.id) ?? [])
  }, [savedFacts, entries])
  return { entries, facts, savedHomeWorkers }
}
