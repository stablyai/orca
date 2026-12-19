import { useMemo } from 'react'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botSidebarEntryKey, poppedOutBotEntryKeys } from './bot-sidebar-entry-keys'
import { botPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  type DesktopBotSidebarEntry,
  useBotHomeWorkers,
  useBotSidebarActivity,
  useBotSidebarArrangement
} from './use-bot-sidebar-arrangement'
import { useBotSidebarSquadRows } from './use-bot-sidebar-squad-rows'

export function useBotSidebarRows({
  savedEntries,
  windowScoped,
  tabScoped,
  activeWorkspaceId,
  activeBotMatchWorkspaceId
}: {
  savedEntries: DesktopBotSidebarEntry[]
  windowScoped: boolean
  tabScoped: boolean
  activeWorkspaceId: string | null
  activeBotMatchWorkspaceId: string | null
}) {
  // Compute home & worker statuses once and share across sorting and folded preview.
  const ownershipIndex = useWindowOwnershipIndex()
  const poppedOutEntryKeys = useMemo(
    () => poppedOutBotEntryKeys(savedEntries, ownershipIndex),
    [savedEntries, ownershipIndex]
  )
  const savedHomeBots = useMemo(
    () =>
      savedEntries.map((entry) => ({
        home: entry.home,
        bot: entry.kind === 'bot' && !poppedOutEntryKeys.has(entry.id) ? entry.bot : null
      })),
    [savedEntries, poppedOutEntryKeys]
  )
  const savedHomeWorkers = useBotHomeWorkers(savedHomeBots)
  const homeWorkersByHostIdentity = useMemo(
    () =>
      new Map(
        savedEntries.map((entry, index) => [
          getFolderWorkspaceHostIdentity(entry.home),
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
  const sortSignals = useMemo(
    () => new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact.sortSignal])),
    [savedFacts]
  )
  // Hide sleeping bots keeps the open bot and any popped-out bot (it is open in another window, §4.1).
  const asleepIds = useMemo(
    () =>
      new Set(
        savedFacts
          .filter(
            (fact) =>
              botPreviewSignal(fact) === null &&
              !poppedOutEntryKeys.has(botSidebarEntryKey(fact.bot)) &&
              activeBotMatchWorkspaceId !== folderWorkspaceKey(fact.home.id) &&
              !homeWorkersByHostIdentity
                .get(getFolderWorkspaceHostIdentity(fact.home))
                ?.workers.some((worker) => worker.id === activeWorkspaceId)
          )
          .map((fact) => botSidebarEntryKey(fact.bot))
      ),
    [
      savedFacts,
      poppedOutEntryKeys,
      activeWorkspaceId,
      activeBotMatchWorkspaceId,
      homeWorkersByHostIdentity
    ]
  )
  const activityOf = useBotSidebarActivity(savedEntries, savedHomeWorkers, asleepIds, sortSignals)
  const entries = useBotSidebarArrangement(savedEntries, activityOf, poppedOutEntryKeys, tabScoped)
  const factsByBotKey = useMemo(
    () => new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact])),
    [savedFacts]
  )
  const facts = useMemo(
    () => entries.flatMap((entry) => factsByBotKey.get(entry.id) ?? []),
    [factsByBotKey, entries]
  )
  const squadRows = useBotSidebarSquadRows(
    savedEntries,
    factsByBotKey,
    activityOf,
    poppedOutEntryKeys,
    windowScoped
  )
  const displayRows = useMemo(
    () =>
      windowScoped
        ? entries.map((entry) => ({ ...entry, depth: 0 as const, squadId: null }))
        : squadRows,
    [windowScoped, entries, squadRows]
  )
  return { entries, displayRows, facts, homeWorkers: savedHomeWorkers }
}
