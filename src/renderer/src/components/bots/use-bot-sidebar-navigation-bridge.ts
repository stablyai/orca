// Feeds previous / next bot shortcuts the rows the Bots section shows, in its order.
import { useMemo } from 'react'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { useBotGroups } from '@/lib/bot-group-list'
import { useBotHomeWorkspaces, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId
} from '#shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '#shared/folder-workspaces/folder-workspace-worktree'
import { botPreviewSignal } from '#shared/bots/bot-collapsed-preview'
import { botSidebarEntryKey, getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { useBotHomeWorkers, useBotSidebarArrangement } from './use-bot-sidebar-arrangement'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import { useBotSidebarNavigation } from './use-bot-sidebar-navigation'
import { useSidebarBotsSectionShown } from './sidebar-bots-section-shown'

const NO_ENTRIES: never[] = []

export function useBotSidebarNavigationBridge(onOpenBot: () => void): void {
  const botsEnabled = useBotsEnabled()
  const sidebarBody = useAppStore((s) => s.sidebarBody ?? 'workspaces')
  // Only step through rows the Bots section could be showing; the agents body hides it.
  const enabled = useSidebarBotsSectionShown(botsEnabled && sidebarBody !== 'agents')
  const bots = useBots(enabled)
  const groups = useBotGroups(enabled)
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const activeWorkspaceId = useAppStore((s) =>
    s.activeView === 'tasks' ||
    s.activeView === 'activity' ||
    selectActiveBotGroupRoomId(s) !== null
      ? null
      : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const activeHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId ?? null)
  const savedEntries = useMemo(
    () => (enabled ? getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces) : NO_ENTRIES),
    [enabled, bots, groups, folderWorkspaces]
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
  // Hide sleeping bots keeps the open bot, as the section's own list does.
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
  const entries = useBotSidebarArrangement(savedEntries, savedHomeWorkers, asleepIds)
  useBotSidebarNavigation({ enabled, entries, activeWorkspaceId, activeHostId, onOpenBot })
}
