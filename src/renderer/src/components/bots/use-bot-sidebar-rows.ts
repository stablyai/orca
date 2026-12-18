import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  getBotSidebarListRows,
  getVisibleBotSidebarEntries
} from '../../../../shared/bots/bot-sidebar-group-rows'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { botPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import { useBotHomeWorkers, useBotSidebarArrangement } from './use-bot-sidebar-arrangement'
import { useBotPreviewFacts } from './BotCollapsedPreview'
import {
  botGroupMemberEntryKeys,
  botSidebarEntryKey,
  poppedOutBotEntryKeys
} from './bot-sidebar-entry-keys'
import { selectOpenBotGroupId, unfoldBotGroupHolding } from './bot-sidebar-open-group'
import { botSidebarGroupUnfolders } from './reveal-bot-sidebar-row'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

/** Apply the window's filters before grouping, so a bot whose room lives elsewhere stays visible. */
export function useBotSidebarRows({
  savedEntries,
  listRef,
  activeWorkspaceId,
  activeBotMatchWorkspaceId,
  tabScoped
}: {
  savedEntries: readonly BotSidebarSelectionEntry[]
  listRef: React.RefObject<HTMLDivElement | null>
  activeWorkspaceId: string | null
  activeBotMatchWorkspaceId: string | null
  tabScoped: boolean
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
  const entries = useBotSidebarArrangement(
    savedEntries,
    savedHomeWorkers,
    asleepIds,
    sortSignals,
    poppedOutEntryKeys,
    { ignoreFilters: tabScoped }
  )
  const factsByKey = useMemo(
    () => new Map(savedFacts.map((fact) => [botSidebarEntryKey(fact.bot), fact])),
    [savedFacts]
  )
  const facts = useMemo(
    () => entries.flatMap((entry) => factsByKey.get(entry.id) ?? []),
    [factsByKey, entries]
  )
  const openGroupId = useAppStoreFields(['collapsedGroups'], selectOpenBotGroupId)
  const rows = useMemo(
    () => getBotSidebarListRows(entries, botGroupMemberEntryKeys, openGroupId),
    [entries, openGroupId]
  )
  const visibleEntries = useMemo(() => getVisibleBotSidebarEntries(rows), [rows])
  const rowsRef = useRef(rows)
  useLayoutEffect(() => {
    rowsRef.current = rows
  }, [rows])
  const unfoldGroupFor = useCallback(
    (entryKey: string) => unfoldBotGroupHolding(rowsRef.current, entryKey),
    []
  )
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) {
      return
    }
    botSidebarGroupUnfolders.set(list, unfoldGroupFor)
    return () => {
      botSidebarGroupUnfolders.delete(list)
    }
  }, [listRef, unfoldGroupFor])
  return {
    entries,
    rows,
    visibleEntries,
    facts,
    factsByKey,
    homeWorkers: savedHomeWorkers,
    poppedOutEntryKeys,
    unfoldGroupFor
  }
}
