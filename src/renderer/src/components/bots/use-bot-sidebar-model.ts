import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useBots, useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import {
  getActiveSidebarWorkspaceId,
  folderWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { botPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import { botSidebarEntryKey, getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import { useBotHomeWorkers, useBotSidebarArrangement } from './use-bot-sidebar-arrangement'

export function useBotSidebarModel() {
  const bots = useBots()
  const groups = useBotGroups()
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const activeWorkspaceId = useAppStore((s) =>
    s.activeView === 'tasks' ||
    s.activeView === 'activity' ||
    selectActiveBotGroupRoomId(s) !== null
      ? null
      : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const savedHomes = useMemo(() => savedEntries.map((entry) => entry.home), [savedEntries])
  const savedHomeBots = useMemo(
    () =>
      savedEntries.map((entry) => ({
        home: entry.home,
        bot: entry.kind === 'bot' ? entry.bot : null
      })),
    [savedEntries]
  )
  const savedHomeWorkers = useBotHomeWorkers(savedHomeBots)
  const homeWorkersByHostIdentity = useMemo(
    () =>
      new Map(
        savedHomes.map((home, index) => [
          getFolderWorkspaceHostIdentity(home),
          savedHomeWorkers[index]!
        ])
      ),
    [savedHomes, savedHomeWorkers]
  )
  const savedRows = useMemo(
    () => savedEntries.flatMap((entry) => (entry.kind === 'bot' ? [entry] : [])),
    [savedEntries]
  )
  const savedFacts = useBotPreviewFacts(savedRows, homeWorkersByHostIdentity)
  const sortSignals = useMemo(
    () => new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact.sortSignal])),
    [savedFacts]
  )
  const asleepIds = useMemo(
    () =>
      new Set(
        savedFacts
          .filter(
            (fact) =>
              botPreviewSignal(fact) === null &&
              activeWorkspaceId !== folderWorkspaceKey(fact.home.id) &&
              !homeWorkersByHostIdentity
                .get(getFolderWorkspaceHostIdentity(fact.home))
                ?.workers.some((worker) => worker.id === activeWorkspaceId)
          )
          .map((fact) => botSidebarEntryKey(fact.bot))
      ),
    [savedFacts, activeWorkspaceId, homeWorkersByHostIdentity]
  )
  const entries = useBotSidebarArrangement(savedEntries, savedHomeWorkers, asleepIds, sortSignals)
  return { bots, groups, activeWorkspaceId, savedEntries, savedFacts, entries }
}
