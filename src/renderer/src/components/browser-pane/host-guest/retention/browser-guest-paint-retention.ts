import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useCallback, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { useAppStore } from '../../../../store/index'
import type { AppState } from '../../../../store/types'
import { useBrowserMobileDriverForAny } from '../../../../runtime/browser/ownership/browser-mobile-driver-state'
import { useBrowserRemoteViewerForAny } from '../../../../runtime/browser/ownership/browser-remote-viewer-state'
import { useBrowserAutomationVisibilityForAny } from './browser-automation-visibility'

// Every ancestor must avoid display:none for retained guests; a pane cannot override hidden parents to keep mobile/agent/paired screencasts producing frames.

type BrowserTabPageIdSource = {
  id: string
  activePageId?: string | null
  pageIds?: readonly string[] | null
}

// Why: a stable identity keeps the disabled branch from re-running downstream shallow compares.
const NO_BROWSER_PAGE_IDS: readonly string[] = []
const noopUnsubscribe = (): void => {}
const subscribeToNothing = (): (() => void) => noopUnsubscribe
const getNoBrowserPageIds = (): readonly string[] => NO_BROWSER_PAGE_IDS
// Non-hook helpers so React Compiler does not treat Zustand store methods as bare hook references.
const getAppStoreState = (): AppState => useAppStore.getState()
const SEAM_BROWSER_TAB_FIELDS = ['browserTabsByWorktree'] as const
const subscribeAppStore = (listener: () => void): (() => void) =>
  subscribeAppStoreKeys(SEAM_BROWSER_TAB_FIELDS, listener)
const getNonFloatingBrowserPageIds = (): readonly string[] =>
  collectNonFloatingBrowserPageIds(getAppStoreState().browserTabsByWorktree)
// Cache per immutable tab array so unrelated store writes return the same array ref in O(1).
const browserPageIdsByTabs = new WeakMap<readonly BrowserTabPageIdSource[], readonly string[]>()
// Cache per immutable map ref and weakly intern identical ID lists so title-only or floating-only edits keep array identity without pinning closed tabs.
const nonFloatingBrowserPageIdsByMap = new WeakMap<
  Record<string, readonly BrowserTabPageIdSource[]>,
  readonly string[]
>()
let lastNonFloatingBrowserPageIdsRef: WeakRef<readonly string[]> | null = null

export function collectBrowserPageIds(
  tabs: readonly BrowserTabPageIdSource[] | null | undefined
): readonly string[] {
  // Why the early return: no browser tabs is the common case, avoid allocating an empty array.
  if (!tabs || tabs.length === 0) {
    return NO_BROWSER_PAGE_IDS
  }
  const cached = browserPageIdsByTabs.get(tabs)
  if (cached) {
    return cached
  }
  const ids = tabs.flatMap((tab) =>
    tab.pageIds && tab.pageIds.length > 0 ? tab.pageIds : [tab.activePageId ?? tab.id]
  )
  browserPageIdsByTabs.set(tabs, ids)
  return ids
}

function collectNonFloatingBrowserPageIds(
  browserTabsByWorktree: Record<string, readonly BrowserTabPageIdSource[]>
): readonly string[] {
  const cached = nonFloatingBrowserPageIdsByMap.get(browserTabsByWorktree)
  if (cached) {
    return cached
  }
  const ids: string[] = []
  for (const [worktreeId, tabs] of Object.entries(browserTabsByWorktree)) {
    if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      continue
    }
    ids.push(...collectBrowserPageIds(tabs))
  }
  const next = ids.length > 0 ? ids : NO_BROWSER_PAGE_IDS
  const prev = lastNonFloatingBrowserPageIdsRef?.deref()
  const result =
    prev && next.length === prev.length && next.every((id, index) => id === prev[index])
      ? prev
      : next
  if (result !== prev) {
    lastNonFloatingBrowserPageIdsRef = result === NO_BROWSER_PAGE_IDS ? null : new WeakRef(result)
  }
  nonFloatingBrowserPageIdsByMap.set(browserTabsByWorktree, result)
  return result
}

export function useWorktreeBrowserPageIds(worktreeId: string, enabled = true): readonly string[] {
  const selectPageIds = useShallow((state: AppState) =>
    collectBrowserPageIds(state.browserTabsByWorktree[worktreeId])
  )
  const getSnapshot = useCallback(() => selectPageIds(getAppStoreState()), [selectPageIds])
  return useSyncExternalStore(
    enabled ? subscribeAppStore : subscribeToNothing,
    enabled ? getSnapshot : getNoBrowserPageIds,
    getNoBrowserPageIds
  )
}

export function useBrowserGuestPaintRetention(browserPageIds: readonly string[]): boolean {
  const hasAutomationVisibleBrowser = useBrowserAutomationVisibilityForAny(browserPageIds)
  const hasMobileDrivenBrowser = useBrowserMobileDriverForAny(browserPageIds)
  const hasRemotelyViewedBrowser = useBrowserRemoteViewerForAny(browserPageIds)
  return hasAutomationVisibleBrowser || hasMobileDrivenBrowser || hasRemotelyViewedBrowser
}

// Scan only for hidden callers. Include automation bootstrap: mobile driving starts after guest registration, so driver-only gating would deadlock a cold phone screencast.
// Exclude Floating Workspace: FloatingTerminalPanel mounts at app root and owns its own guest paint retention.
export function useAnyBrowserGuestNeedsPaint(enabled: boolean): boolean {
  const browserPageIds = useSyncExternalStore(
    enabled ? subscribeAppStore : subscribeToNothing,
    enabled ? getNonFloatingBrowserPageIds : getNoBrowserPageIds,
    getNoBrowserPageIds
  )
  return useBrowserGuestPaintRetention(browserPageIds)
}
