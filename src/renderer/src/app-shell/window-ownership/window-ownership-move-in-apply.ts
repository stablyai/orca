import type { WindowOwnershipSnapshot } from '../../../../shared/window-ownership/window-claims'
import {
  isWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { collectLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { isTransientEditorContentType } from '#shared/workspace-layout/editor-tabs/saved-editor-tab-restore'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { withSavedStrandedDrafts } from '@/lib/workspace/persistence/stranded-editor-drafts'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { showPaneWithCaret } from '@/lib/workspace/ownership/moved-in-pane-caret'
import type { MovedInRuntimeWorkspace } from '@/runtime/window-ownership/window-ownership-move-in-detection'

type RehydrationStore = {
  getState: () => AppState
  setState?: (patch: Partial<AppState>) => void
}

function hydrateScopedWorkspaces(
  state: AppState,
  workspaceKeys: readonly string[],
  session: WorkspaceSessionState,
  isRuntimePartition: boolean
): void {
  const validKeys: WorkspaceKey[] = workspaceKeys.map((key) =>
    isWorkspaceKey(key) ? key : worktreeWorkspaceKey(key)
  )
  state.hydrateWorkspaceSession(session, {
    replaceWorkspaceKeys: workspaceKeys,
    additionalValidWorkspaceKeys: validKeys,
    preserveActiveSelection: true,
    ...(isRuntimePartition ? { serverSavedTerminalKeys: new Set(workspaceKeys) } : {})
  })
  state.hydrateEditorSession(session, {
    replaceWorkspaceKeys: workspaceKeys,
    additionalValidWorkspaceKeys: validKeys,
    preserveActiveSelection: true
  })
  state.hydrateTabsSession(session, {
    replaceWorkspaceKeys: workspaceKeys,
    additionalValidWorkspaceKeys: validKeys
  })
  state.hydrateBrowserSession(session, {
    replaceWorkspaceKeys: workspaceKeys,
    additionalValidWorkspaceKeys: validKeys
  })
}

/** `current` plus the saved entries it lacks; the same object when nothing is added. */
function withMissingEntries<T>(
  current: Record<string, T> | undefined,
  saved: Record<string, T> | undefined,
  mayAdd: (key: string) => boolean = () => true,
  heldElsewhere?: Record<string, unknown>
): Record<string, T> | undefined {
  const missing = Object.entries(saved ?? {}).filter(
    ([key]) => mayAdd(key) && !(key in (current ?? {})) && !(heldElsewhere && key in heldElsewhere)
  )
  return missing.length > 0 ? { ...current, ...Object.fromEntries(missing) } : current
}

/** Fill in a tab's missing saved scrollback; a saved ref is skipped where a buffer exists. */
function mergeSavedScrollback(
  fresh: AppState,
  tabId: string,
  session: WorkspaceSessionState
): void {
  const savedLocal = session.localOnlyScrollbackByTabId?.[tabId]
  if (
    savedLocal &&
    Object.keys(savedLocal).length > 0 &&
    !(tabId in fresh.localOnlyScrollbackByTabId) &&
    !(fresh.ptyIdsByTabId[tabId]?.length > 0)
  ) {
    fresh.setTabLocalOnlyScrollback(tabId, savedLocal)
  }
  const saved = session.terminalLayoutsByTabId[tabId]
  const layout = fresh.terminalLayoutsByTabId[tabId]
  if (!saved || !layout || !(saved.buffersByLeafId || saved.scrollbackRefsByLeafId)) {
    return
  }
  const leaves = new Set(collectLeafIds(layout.root))
  const liveLeaves = new Set(Object.keys(layout.ptyIdsByLeafId ?? {}))
  const isIdleLeaf = (leafId: string): boolean => leaves.has(leafId) && !liveLeaves.has(leafId)
  const buffers = withMissingEntries(layout.buffersByLeafId, saved.buffersByLeafId, isIdleLeaf)
  const refs = withMissingEntries(
    layout.scrollbackRefsByLeafId,
    saved.scrollbackRefsByLeafId,
    isIdleLeaf,
    buffers
  )
  if (buffers !== layout.buffersByLeafId || refs !== layout.scrollbackRefsByLeafId) {
    fresh.setTabLayout(tabId, {
      ...layout,
      ...(buffers ? { buffersByLeafId: buffers } : {}),
      ...(refs ? { scrollbackRefsByLeafId: refs } : {})
    })
  }
}

/** Adds the saved pages, with their notes, of browser tabs this window has no pages for. */
function browserPagesPatch(
  fresh: AppState,
  workspaceKeys: readonly string[],
  session: WorkspaceSessionState
): Partial<AppState> {
  const pages: AppState['browserPagesByWorkspace'] = {}
  const notes: AppState['browserAnnotationsByPageId'] = {}
  const browserTabIds = new Set(
    workspaceKeys.flatMap((ws) => (session.browserTabsByWorktree?.[ws] ?? []).map((tab) => tab.id))
  )
  for (const tabId of browserTabIds) {
    const savedPages = session.browserPagesByWorkspace?.[tabId]
    if (!savedPages?.length || tabId in fresh.browserPagesByWorkspace) {
      continue
    }
    // The store keeps a page's notes beside its record.
    pages[tabId] = savedPages.map(({ annotations, ...page }) => {
      if (annotations?.length) {
        notes[page.id] = annotations
      }
      return page
    })
  }
  return Object.keys(pages).length > 0
    ? {
        browserPagesByWorkspace: { ...fresh.browserPagesByWorkspace, ...pages },
        browserAnnotationsByPageId: { ...fresh.browserAnnotationsByPageId, ...notes }
      }
    : {}
}

function mergeNonClobberingMainOwnedState(
  store: RehydrationStore,
  workspaceKeys: readonly string[],
  allStillOwned: readonly string[],
  session: WorkspaceSessionState
): void {
  const fresh = store.getState()
  const tabIds = new Set(
    workspaceKeys.flatMap((ws) => (session.tabsByWorktree[ws] ?? []).map((tab) => tab.id))
  )
  for (const tabId of tabIds) {
    mergeSavedScrollback(fresh, tabId, session)
  }
  if (!store.setState) {
    return
  }
  const patch: Partial<AppState> = {}
  if (workspaceKeys.length > 0) {
    const stranded = fresh.strandedEditorDrafts
    patch.strandedEditorDrafts = withSavedStrandedDrafts(stranded, workspaceKeys, session)
  }
  Object.assign(patch, browserPagesPatch(fresh, workspaceKeys, session))
  const frontmatter = fresh.markdownFrontmatterVisible
  const nextFrontmatter = withMissingEntries(frontmatter, session.markdownFrontmatterVisible)
  if (nextFrontmatter !== frontmatter) {
    patch.markdownFrontmatterVisible = nextFrontmatter
  }
  const visits = fresh.lastVisitedAtByWorktreeId
  const savedVisits = allStillOwned.length > 0 ? session.lastVisitedAtByWorktreeId : undefined
  const newerVisits = Object.entries(savedVisits ?? {}).filter(
    ([key, at]) => at > (visits[key] ?? 0)
  )
  if (newerVisits.length > 0) {
    patch.lastVisitedAtByWorktreeId = { ...visits, ...Object.fromEntries(newerVisits) }
  }
  if (Object.keys(patch).length > 0) {
    store.setState(patch)
  }
}

export type BoundedTimerPool = {
  readonly sleep: (delayMs: number) => Promise<boolean>
  readonly raceWithTimeout: <T>(promise: Promise<T>, timeoutMs: number, label: string) => Promise<T>
  readonly dispose: () => void
}

/** Cancellable timer pool for rehydration backoff and request timeouts so dispose clears all handles. */
export function createBoundedTimerPool(): BoundedTimerPool {
  let disposed = false
  const active = new Set<{
    readonly timer: ReturnType<typeof setTimeout>
    readonly cancel: () => void
  }>()

  const sleep = (delayMs: number): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      if (disposed) {
        resolve(false)
        return
      }
      const handle = {
        timer: setTimeout(() => {
          active.delete(handle)
          resolve(!disposed)
        }, delayMs),
        cancel: () => {
          clearTimeout(handle.timer)
          active.delete(handle)
          resolve(false)
        }
      }
      active.add(handle)
    })

  const raceWithTimeout = <T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (disposed) {
        reject(new Error(`${label} aborted: rehydrator disposed`))
        return
      }
      let settled = false
      const finish = (cb: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(handle.timer)
        active.delete(handle)
        cb()
      }
      const handle = {
        timer: setTimeout(
          () => finish(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`))),
          Math.max(1, timeoutMs)
        ),
        cancel: () => finish(() => reject(new Error(`${label} aborted: rehydrator disposed`)))
      }
      active.add(handle)
      promise.then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(error))
      )
    })

  return {
    sleep,
    raceWithTimeout,
    dispose: () => {
      disposed = true
      for (const handle of active) {
        handle.cancel()
      }
    }
  }
}

/** A workspace drawn before its saved view arrived shows its first tabs: show the saved ones, unless the user picked since. */
function restoreSavedSelection(state: AppState, ws: string, session: WorkspaceSessionState): void {
  const groups = state.groupsByWorktree[ws] ?? []
  const untouched =
    state.activeGroupIdByWorktree[ws] === groups[0]?.id &&
    groups.every(
      ({ tabOrder, activeTabId, recentTabIds }) =>
        activeTabId === (tabOrder[0] ?? null) && (recentTabIds?.length ?? 0) <= 1
    )
  if (!untouched) {
    return
  }
  for (const { id, activeTabId } of session.tabGroups?.[ws] ?? []) {
    const group = groups.find((entry) => entry.id === id)
    if (
      activeTabId &&
      activeTabId !== group?.activeTabId &&
      group?.tabOrder.includes(activeTabId)
    ) {
      state.activateTab(activeTabId, { worktreeId: ws, preservePreview: true, recordFocus: false })
    }
  }
  const activeGroupId = session.activeGroupIdByWorktree?.[ws]
  if (activeGroupId && groups.some((entry) => entry.id === activeGroupId)) {
    state.focusGroup(ws, activeGroupId)
  }
  for (const { id } of session.tabsByWorktree[ws] ?? []) {
    const leafId = session.terminalLayoutsByTabId[id]?.activeLeafId
    showPaneWithCaret(id, leafId, useAppStore.getState().activeTabId === id)
  }
}

/** Apply moved-in session state for either a runtime partition (full scoped hydration) or a main-owned partition (local/ssh). */
export function applyMovedInSessionRehydration(params: {
  readonly store: RehydrationStore
  readonly isRuntimePartition: boolean
  readonly snapshot: WindowOwnershipSnapshot
  readonly entries: readonly MovedInRuntimeWorkspace[]
  readonly stillOwned: readonly string[]
  readonly session: WorkspaceSessionState
}): void {
  const { store, isRuntimePartition, snapshot, entries, stillOwned, session } = params
  const state = store.getState()
  if (isRuntimePartition) {
    hydrateScopedWorkspaces(state, stillOwned, session, isRuntimePartition)
    return
  }
  // On main-owned partitions (local/ssh), layout frames own structure and live PTYs. Only run
  // full scoped hydration on unvisited, non-split workspaces without live PTYs; active/live/split
  // workspaces receive a non-clobbering merge of missing scrollback and view facts.
  const splitWorkspaceKeys = new Set(
    entries
      .filter((entry) => (snapshot.splitByWorkspace?.[entry.identity]?.length ?? 0) > 0)
      .map((entry) => entry.workspaceKey)
  )
  const unvisitedNonSplit: string[] = []
  const activeOrLiveOrSplit: string[] = []
  for (const ws of stillOwned) {
    const hasLivePty = (state.tabsByWorktree[ws] ?? []).some(
      (tab) => (state.ptyIdsByTabId[tab.id]?.length ?? 0) > 0
    )
    // Shown but not drawn yet: nothing to clobber, and hydrating first lets it draw the saved tabs.
    const isDrawn = (state.groupsByWorktree[ws]?.length ?? 0) > 0
    // A session holds no diff, conflict or check tabs: hydrating would drop the drawn ones.
    const drawsUnsavedTabs = state.unifiedTabsByWorktree[ws]?.some((tab) =>
      isTransientEditorContentType(tab.contentType)
    )
    if (
      (ws === state.activeWorktreeId && isDrawn) ||
      splitWorkspaceKeys.has(ws) ||
      hasLivePty ||
      drawsUnsavedTabs
    ) {
      activeOrLiveOrSplit.push(ws)
    } else {
      unvisitedNonSplit.push(ws)
    }
  }
  if (unvisitedNonSplit.length > 0) {
    hydrateScopedWorkspaces(state, unvisitedNonSplit, session, isRuntimePartition)
  }
  mergeNonClobberingMainOwnedState(store, activeOrLiveOrSplit, stillOwned, session)
  for (const ws of activeOrLiveOrSplit) {
    if (!splitWorkspaceKeys.has(ws)) {
      restoreSavedSelection(store.getState(), ws, session)
    }
  }
}
