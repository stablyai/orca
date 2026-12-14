import { useEffect, useMemo, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { OtherWindowTabOverview } from '../../../../../shared/window-ownership/window-ownership-contracts'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { SearchableBrowserPage } from '@/lib/browser/palette/browser-palette-search'
import type { SearchableSimulatorTab } from '@/lib/simulator/search/simulator-palette-search-types'
import type { SearchableWorkspaceTab } from '@/lib/workspace/search/tabs/workspace-tab-search-types'
import {
  currentWindowKey,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { buildOtherWindowPaletteEntries } from './other-window-palette-entries'

const EMPTY_OVERVIEW: readonly OtherWindowTabOverview[] = []

type OverviewState = {
  readonly snapshotKey: string
  readonly entries: readonly OtherWindowTabOverview[]
}

const INITIAL_STATE: OverviewState = { snapshotKey: '', entries: EMPTY_OVERVIEW }

/** Fetch cross-window tab overview for split workspaces and other bot windows while Cmd+J is open; zero IPC otherwise. */
export function useOtherWindowTabsOverview(active: boolean): {
  readonly entries: readonly OtherWindowTabOverview[]
  readonly ready: boolean
} {
  const snapshot = useWindowOwnershipSnapshot()
  const split = snapshot.splitByWorkspace
  const hasSplitWorkspaces = split !== undefined && Object.keys(split).length > 0
  const thisWindowKey = currentWindowKey()
  const otherBotWindowKeys = snapshot.claims
    .filter(
      (entry) =>
        entry.windowKey !== thisWindowKey && entry.claims.some((claim) => claim.kind === 'bot')
    )
    .map((entry) => entry.windowKey)
  const listOtherWindowTabs =
    typeof window !== 'undefined' ? window.api?.ownership?.listOtherWindowTabs : undefined
  const shouldFetch =
    active &&
    (hasSplitWorkspaces || otherBotWindowKeys.length > 0) &&
    typeof listOtherWindowTabs === 'function'
  // Keyed on split + bot-window ownership so a stale response from a prior open never sticks.
  const requestKey = shouldFetch
    ? JSON.stringify({ split: split ?? null, bots: otherBotWindowKeys })
    : ''
  const [state, setState] = useState<OverviewState>(INITIAL_STATE)

  useEffect(() => {
    if (!shouldFetch || !listOtherWindowTabs) {
      return
    }
    let cancelled = false
    void listOtherWindowTabs()
      .then((entries) => {
        if (!cancelled) {
          setState({ snapshotKey: requestKey, entries: Array.isArray(entries) ? entries : [] })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ snapshotKey: requestKey, entries: EMPTY_OVERVIEW })
        }
      })
    return () => {
      cancelled = true
    }
  }, [listOtherWindowTabs, requestKey, shouldFetch])

  if (!shouldFetch) {
    return { entries: EMPTY_OVERVIEW, ready: true }
  }
  const ready = state.snapshotKey === requestKey
  return { entries: ready ? state.entries : EMPTY_OVERVIEW, ready }
}

type MergeOtherWindowEntriesArgs = {
  readonly active: boolean
  readonly localBrowserPageEntries: SearchableBrowserPage[]
  readonly localSimulatorTabEntries: SearchableSimulatorTab[]
  readonly localWorkspaceTabEntries: SearchableWorkspaceTab[]
  readonly resolveWorktree: (
    worktreeId: string,
    executionHostId?: ExecutionHostId
  ) => Worktree | undefined
  readonly repoMap: ReadonlyMap<string, { displayName?: string | null }>
  readonly repoMapByHostIdentity?: ReadonlyMap<string, { displayName?: string | null }>
  readonly worktreeOrder: ReadonlyMap<string, number>
  readonly activeWorktreeId: string | null
  readonly activeWorkspaceExecutionHostId?: ExecutionHostId | null
}

/** Merge tabs held by other windows of split workspaces into Cmd+J's local searchable lists. */
export function useOtherWindowMergedPaletteEntries({
  active,
  localBrowserPageEntries,
  localSimulatorTabEntries,
  localWorkspaceTabEntries,
  resolveWorktree,
  repoMap,
  repoMapByHostIdentity,
  worktreeOrder,
  activeWorktreeId,
  activeWorkspaceExecutionHostId
}: MergeOtherWindowEntriesArgs): {
  readonly browserPageEntries: SearchableBrowserPage[]
  readonly simulatorTabEntries: SearchableSimulatorTab[]
  readonly workspaceTabEntries: SearchableWorkspaceTab[]
  readonly otherWindowTabsReady: boolean
} {
  const otherWindowOverview = useOtherWindowTabsOverview(active)
  const otherWindowPaletteEntries = useMemo(() => {
    if (otherWindowOverview.entries.length === 0) {
      return null
    }
    const localWorkspaceTabIds = new Set(
      localWorkspaceTabEntries.map(
        (entry) =>
          `${entry.tab.executionHostId ?? entry.worktree.hostId ?? LOCAL_EXECUTION_HOST_ID}|${entry.tab.id}`
      )
    )
    const localBrowserWorkspaceIds = new Set(
      localBrowserPageEntries.map(
        (entry) =>
          `${entry.executionHostId ?? entry.worktree.hostId ?? LOCAL_EXECUTION_HOST_ID}|${entry.workspace.id}`
      )
    )
    const localSimulatorTabIds = new Set(
      localSimulatorTabEntries.map(
        (entry) =>
          `${entry.tab.executionHostId ?? entry.worktree.hostId ?? LOCAL_EXECUTION_HOST_ID}|${entry.tab.id}`
      )
    )
    return buildOtherWindowPaletteEntries({
      overview: otherWindowOverview.entries,
      resolveWorktree,
      repoMap,
      repoMapByHostIdentity,
      worktreeOrder,
      activeWorktreeId,
      activeWorkspaceExecutionHostId,
      localWorkspaceTabIds,
      localBrowserWorkspaceIds,
      localSimulatorTabIds
    })
  }, [
    activeWorktreeId,
    activeWorkspaceExecutionHostId,
    localBrowserPageEntries,
    localSimulatorTabEntries,
    localWorkspaceTabEntries,
    otherWindowOverview.entries,
    repoMap,
    repoMapByHostIdentity,
    resolveWorktree,
    worktreeOrder
  ])
  const browserPageEntries = useMemo(
    () =>
      otherWindowPaletteEntries && otherWindowPaletteEntries.browserPages.length > 0
        ? [...localBrowserPageEntries, ...otherWindowPaletteEntries.browserPages]
        : localBrowserPageEntries,
    [localBrowserPageEntries, otherWindowPaletteEntries]
  )
  const simulatorTabEntries = useMemo(
    () =>
      otherWindowPaletteEntries && otherWindowPaletteEntries.simulatorTabs.length > 0
        ? [...localSimulatorTabEntries, ...otherWindowPaletteEntries.simulatorTabs]
        : localSimulatorTabEntries,
    [localSimulatorTabEntries, otherWindowPaletteEntries]
  )
  const workspaceTabEntries = useMemo(
    () =>
      otherWindowPaletteEntries && otherWindowPaletteEntries.workspaceTabs.length > 0
        ? [...localWorkspaceTabEntries, ...otherWindowPaletteEntries.workspaceTabs]
        : localWorkspaceTabEntries,
    [localWorkspaceTabEntries, otherWindowPaletteEntries]
  )
  return {
    browserPageEntries,
    simulatorTabEntries,
    workspaceTabEntries,
    otherWindowTabsReady: otherWindowOverview.ready
  }
}
