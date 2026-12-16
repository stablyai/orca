import { useLayoutEffect, useMemo, useState } from 'react'
import {
  buildExplicitEntriesByTabId,
  type TabPaneInputSources
} from '../../../../../shared/sidebar-list/sorting/smart-attention'
import {
  orderRecentWorkspaceTabs,
  type RecentWorkspaceTabRow
} from '@/lib/workspace/search/palette/recent-workspace-tab-rows'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  EMPTY_RECENT_TAB_ORDER,
  type OpenTabRecentRow,
  type PaletteItem
} from '../worktree-jump-palette-model'
import { shouldIncludeOpenTabInRecentSection } from './worktree-jump-palette-recent-inclusion'
import type { WorktreeJumpPaletteFilter } from '../results/use-worktree-jump-palette-filter'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteOpenTabs } from './use-worktree-jump-palette-open-tabs'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteWorktrees } from '../workspaces/use-worktree-jump-palette-worktrees'
import {
  getPaletteWorktreeExecutionHostId,
  getPaletteWorktreeIdentity
} from '@/lib/workspace/search/palette-repo-resolution'
import { encodePaletteIdentity } from '../../../../../shared/palette-match/palette-ranking'

type WorktreeJumpPaletteRecentTabsInput = WorktreeJumpPaletteStoreState &
  WorktreeJumpPaletteOpenTabs &
  Pick<WorktreeJumpPaletteWorktrees, 'resolveWorktree'> &
  Pick<WorktreeJumpPaletteFilter, 'filter'> &
  Pick<
    WorktreeJumpPaletteLocalState,
    | 'openSession'
    | 'showingRecents'
    | 'selectionMovedByUserRef'
    | 'autoSelectedItemIdRef'
    | 'setSelectedItemId'
  >

type RecentTabOrderSnapshot = {
  session: object
  filter: WorktreeJumpPaletteFilter['filter']
  otherWindowOverview: WorktreeJumpPaletteOpenTabs['otherWindowOverview']
  order: readonly string[]
  attentionReady: boolean
}

export function useWorktreeJumpPaletteRecentTabs({
  tabsByWorktree,
  agentStatusByPaneKey,
  migrationUnsupportedByPtyId,
  ptyIdsByTabId,
  runtimePaneTitlesByTabId,
  terminalLayoutsByTabId,
  openTabItems,
  workspaceTabEntries,
  simulatorTabEntries,
  browserPageEntries,
  otherWindowOverview,
  resolveWorktree,
  unreadTerminalTabs,
  unreadAgentCompletionPanes,
  openSession,
  resultsReady,
  showingRecents,
  selectionMovedByUserRef,
  filter,
  autoSelectedItemIdRef,
  setSelectedItemId
}: WorktreeJumpPaletteRecentTabsInput) {
  const tabFocusTimes = useMemo(() => {
    const times = new Map<string, number | undefined>()
    for (const entry of [...workspaceTabEntries, ...simulatorTabEntries]) {
      times.set(
        encodePaletteIdentity(['tab', getPaletteWorktreeIdentity(entry.worktree), entry.tab.id]),
        entry.tab.lastFocusedAt
      )
    }
    for (const entry of browserPageEntries) {
      times.set(
        encodePaletteIdentity(['page', getPaletteWorktreeIdentity(entry.worktree), entry.page.id]),
        entry.lastFocusedAt
      )
    }
    return times
  }, [workspaceTabEntries, simulatorTabEntries, browserPageEntries])
  const occurrenceIds = useMemo(() => {
    const counts = new Map<string, number>()
    return openTabItems.map((item) => {
      const base = item.id
      const ordinal = counts.get(base) ?? 0
      counts.set(base, ordinal + 1)
      return `recent-tab:${base}:${ordinal}`
    })
  }, [openTabItems])
  const terminalTabsByWorktree = useMemo(() => {
    const byWorktree = new Map<string, Map<string, TerminalTab | null>>()
    for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
      const byId = new Map<string, TerminalTab | null>()
      for (const tab of tabs ?? []) {
        byId.set(tab.id, byId.has(tab.id) ? null : tab)
      }
      byWorktree.set(worktreeId, byId)
    }
    return byWorktree
  }, [tabsByWorktree])
  const recentTabPaneSources = useMemo<TabPaneInputSources>(
    () => ({
      entriesByTabId: buildExplicitEntriesByTabId(
        agentStatusByPaneKey,
        migrationUnsupportedByPtyId
      ),
      ptyIdsByTabId,
      runtimePaneTitlesByTabId,
      terminalLayoutsByTabId
    }),
    [
      agentStatusByPaneKey,
      migrationUnsupportedByPtyId,
      ptyIdsByTabId,
      runtimePaneTitlesByTabId,
      terminalLayoutsByTabId
    ]
  )
  const openTabRecentRows = useMemo<OpenTabRecentRow[]>(() => {
    const entries: OpenTabRecentRow[] = []
    for (const [index, item] of openTabItems.entries()) {
      const worktree = resolveWorktree(item.result.worktreeId, item.result.executionHostId)
      if (!worktree) {
        continue
      }
      const occurrenceId = occurrenceIds[index]!
      entries.push({
        item,
        occurrenceId,
        worktree,
        row: {
          id: item.id,
          occurrenceId,
          worktreeId: worktree.id,
          worktreeHostId: getPaletteWorktreeExecutionHostId(worktree),
          lastFocusedAt: tabFocusTimes.get(
            encodePaletteIdentity([
              item.type === 'browser-page' ? 'page' : 'tab',
              getPaletteWorktreeIdentity(worktree),
              item.type === 'browser-page' ? item.result.pageId : item.result.tabId
            ])
          ),
          unifiedTabId: item.type === 'browser-page' ? null : item.result.tabId,
          terminalTab:
            item.type === 'workspace-tab' && item.result.contentType === 'terminal'
              ? (terminalTabsByWorktree.get(worktree.id)?.get(item.result.entityId) ?? null)
              : null,
          worktreeLastActivityAt: worktree.lastActivityAt
        }
      })
    }
    return entries
  }, [occurrenceIds, openTabItems, resolveWorktree, terminalTabsByWorktree, tabFocusTimes])
  const recentTabRowByItem = useMemo(
    () => new Map(openTabRecentRows.map(({ item, row }) => [item, row])),
    [openTabRecentRows]
  )
  const [snapshot, setSnapshot] = useState<RecentTabOrderSnapshot | null>(null)
  const recentTabSnapshot =
    snapshot?.session === openSession && snapshot.filter === filter ? snapshot : null
  const orderCurrent = recentTabSnapshot?.otherWindowOverview === otherWindowOverview
  const recentOrderAttentionIncomplete = useMemo(() => {
    for (const { item, worktree, row } of openTabRecentRows) {
      if (
        item.type !== 'workspace-tab' ||
        item.result.contentType !== 'terminal' ||
        item.result.ownerWindowKey ||
        row.terminalTab ||
        worktree.isArchived
      ) {
        continue
      }
      return true
    }
    return false
  }, [openTabRecentRows])
  useLayoutEffect(() => {
    if (!openSession) {
      autoSelectedItemIdRef.current = null
      return
    }
    if (!resultsReady || !showingRecents) {
      return
    }
    if (
      recentTabSnapshot &&
      (orderCurrent || otherWindowOverview === null) &&
      recentTabSnapshot.order.length > 0 &&
      (recentTabSnapshot.attentionReady || recentOrderAttentionIncomplete)
    ) {
      return
    }
    // Why here: inclusion reads wall time, so it is sampled when the snapshot is captured.
    const now = Date.now()
    const rows: RecentWorkspaceTabRow[] = []
    for (const { item, worktree, row } of openTabRecentRows) {
      if (
        shouldIncludeOpenTabInRecentSection({
          item,
          worktree,
          row,
          paneSources: recentTabPaneSources,
          unreadTerminalTabs,
          unreadAgentCompletionPanes,
          now
        })
      ) {
        rows.push(row)
      }
    }
    const order = orderRecentWorkspaceTabs({ rows })
    if (orderCurrent && order.length === 0 && recentTabSnapshot?.order.length === 0) {
      return
    }
    setSnapshot({
      session: openSession,
      filter,
      order,
      otherWindowOverview,
      attentionReady: !recentOrderAttentionIncomplete
    })
    if (!order.length || selectionMovedByUserRef.current) {
      return
    }
    setSelectedItemId((current) =>
      current === '' || current === autoSelectedItemIdRef.current ? '' : current
    )
  }, [
    autoSelectedItemIdRef,
    filter,
    showingRecents,
    selectionMovedByUserRef,
    openSession,
    openTabRecentRows,
    otherWindowOverview,
    orderCurrent,
    recentOrderAttentionIncomplete,
    recentTabSnapshot,
    recentTabPaneSources,
    resultsReady,
    setSelectedItemId,
    unreadAgentCompletionPanes,
    unreadTerminalTabs
  ])
  const recentOrder = recentTabSnapshot?.order ?? EMPTY_RECENT_TAB_ORDER
  const recentTabItems = useMemo<PaletteItem[]>(() => {
    const itemByOccurrenceId = new Map(
      openTabRecentRows.map(({ occurrenceId, item }) => [occurrenceId, item])
    )
    return recentOrder.flatMap((occurrenceId) => itemByOccurrenceId.get(occurrenceId) ?? [])
  }, [openTabRecentRows, recentOrder])

  return {
    recentTabPaneSources,
    recentTabRowByItem,
    recentTabItems,
    openTabRecentRows,
    // null means the overview is in flight. An empty response still settles the digit.
    recentTabsReady: showingRecents && resultsReady && otherWindowOverview !== null && orderCurrent
  }
}

export type WorktreeJumpPaletteRecentTabs = ReturnType<typeof useWorktreeJumpPaletteRecentTabs>
