import type { WindowOwnershipSnapshot } from '../../../../shared/window-ownership/window-claims'
import {
  isWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { collectLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { AppState } from '@/store/types'
import { getWorktreeIdFromVisitKey } from '@/lib/workspace/activation/worktree-visit-recency'
import { isFrameDrawnServerWorkspace } from '../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import type { MovedInRuntimeWorkspace } from './window-ownership-move-in-detection'

type RehydrationStore = {
  getState: () => AppState
  setState?: (patch: Partial<AppState>) => void
}

function hydrateScopedWorkspaces(
  state: AppState,
  workspaceKeys: readonly string[],
  session: WorkspaceSessionState
): void {
  const validKeys: WorkspaceKey[] = workspaceKeys.map((key) =>
    isWorkspaceKey(key) ? key : worktreeWorkspaceKey(key)
  )
  state.hydrateWorkspaceSession(session, {
    replaceWorkspaceKeys: workspaceKeys,
    additionalValidWorkspaceKeys: validKeys,
    preserveActiveSelection: true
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

function mergeNonClobberingFrameDrawnState(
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
    const savedLocal = session.localOnlyScrollbackByTabId?.[tabId]
    if (
      savedLocal &&
      Object.keys(savedLocal).length > 0 &&
      !(tabId in fresh.localOnlyScrollbackByTabId) &&
      !(fresh.ptyIdsByTabId[tabId]?.length > 0)
    ) {
      fresh.setTabLocalOnlyScrollback(tabId, savedLocal)
    }
    const savedLayout = session.terminalLayoutsByTabId[tabId]
    const existingLayout = fresh.terminalLayoutsByTabId[tabId]
    if (
      savedLayout &&
      existingLayout &&
      (savedLayout.buffersByLeafId || savedLayout.scrollbackRefsByLeafId)
    ) {
      const existingLeaves = new Set(collectLeafIds(existingLayout.root))
      const liveLeaves = new Set(Object.keys(existingLayout.ptyIdsByLeafId ?? {}))
      let nextBuffers = existingLayout.buffersByLeafId
      for (const [leafId, buffer] of Object.entries(savedLayout.buffersByLeafId ?? {})) {
        if (
          existingLeaves.has(leafId) &&
          !liveLeaves.has(leafId) &&
          !(leafId in (nextBuffers ?? {}))
        ) {
          nextBuffers = { ...nextBuffers, [leafId]: buffer }
        }
      }
      let nextRefs = existingLayout.scrollbackRefsByLeafId
      for (const [leafId, ref] of Object.entries(savedLayout.scrollbackRefsByLeafId ?? {})) {
        if (
          existingLeaves.has(leafId) &&
          !liveLeaves.has(leafId) &&
          !(leafId in (nextRefs ?? {})) &&
          !(leafId in (nextBuffers ?? {}))
        ) {
          nextRefs = { ...nextRefs, [leafId]: ref }
        }
      }
      if (
        nextBuffers !== existingLayout.buffersByLeafId ||
        nextRefs !== existingLayout.scrollbackRefsByLeafId
      ) {
        fresh.setTabLayout(tabId, {
          ...existingLayout,
          ...(nextBuffers ? { buffersByLeafId: nextBuffers } : {}),
          ...(nextRefs ? { scrollbackRefsByLeafId: nextRefs } : {})
        })
      }
    }
  }
  // Frames draw an editor's file but never a desktop-only unsaved draft; the session read carries it.
  for (const ws of workspaceKeys) {
    for (const saved of session.openFilesByWorktree?.[ws] ?? []) {
      if (saved.dirtyDraftContent === undefined || saved.readOnly === true) {
        continue
      }
      const file = fresh.openFiles.find((f) => f.worktreeId === ws && f.filePath === saved.filePath)
      if (file && fresh.editorDrafts[file.id] === undefined) {
        fresh.setEditorDraft(file.id, saved.dirtyDraftContent)
        fresh.markFileDirty(file.id, true)
      }
    }
  }
  if (!store.setState) {
    return
  }
  const patch: Partial<AppState> = {}
  const bwIds = new Set(
    workspaceKeys.flatMap((ws) => (session.browserTabsByWorktree?.[ws] ?? []).map((t) => t.id))
  )
  let nextBrowserPages: AppState['browserPagesByWorkspace'] | null = null
  let nextAnnotations: AppState['browserAnnotationsByPageId'] | null = null
  for (const bwId of bwIds) {
    const savedPages = session.browserPagesByWorkspace?.[bwId] ?? []
    // The store keeps a saved page's unsent notes beside its record, as session hydration does;
    // frames may already have drawn the pages without them.
    for (const { id, annotations } of savedPages) {
      if (annotations?.length && !(id in fresh.browserAnnotationsByPageId)) {
        nextAnnotations ??= { ...fresh.browserAnnotationsByPageId }
        nextAnnotations[id] = annotations
      }
    }
    if (savedPages.length > 0 && !(bwId in fresh.browserPagesByWorkspace)) {
      nextBrowserPages ??= { ...fresh.browserPagesByWorkspace }
      nextBrowserPages[bwId] = savedPages.map(({ annotations: _annotations, ...page }) => page)
    }
  }
  if (nextBrowserPages) {
    patch.browserPagesByWorkspace = nextBrowserPages
  }
  if (nextAnnotations) {
    patch.browserAnnotationsByPageId = nextAnnotations
  }
  let nextFrontmatter: AppState['markdownFrontmatterVisible'] | null = null
  for (const [fileId, visible] of Object.entries(session.markdownFrontmatterVisible ?? {})) {
    if (!(fileId in fresh.markdownFrontmatterVisible)) {
      nextFrontmatter ??= { ...fresh.markdownFrontmatterVisible }
      nextFrontmatter[fileId] = visible
    }
  }
  if (nextFrontmatter) {
    patch.markdownFrontmatterVisible = nextFrontmatter
  }
  if (session.lastVisitedAtByWorktreeId) {
    let nextVisited: AppState['lastVisitedAtByWorktreeId'] | null = null
    // A runtime read carries the whole partition: only the moved-in workspaces' visits apply.
    const owned = new Set(allStillOwned)
    for (const [key, ts] of Object.entries(session.lastVisitedAtByWorktreeId)) {
      const existing = fresh.lastVisitedAtByWorktreeId[key] ?? 0
      if (owned.has(getWorktreeIdFromVisitKey(key)) && ts > existing) {
        nextVisited ??= { ...fresh.lastVisitedAtByWorktreeId }
        nextVisited[key] = ts
      }
    }
    if (nextVisited) {
      patch.lastVisitedAtByWorktreeId = nextVisited
    }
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

/** Apply moved-in session state: mirrored workspaces hydrate in full; workspaces layout frames draw only merge what the frames lack. */
export function applyMovedInSessionRehydration(params: {
  readonly store: RehydrationStore
  /** The paired server of a runtime partition, or null for a main-owned (local/ssh) partition. */
  readonly runtimeEnvironmentId: string | null
  readonly snapshot: WindowOwnershipSnapshot
  readonly entries: readonly MovedInRuntimeWorkspace[]
  readonly stillOwned: readonly string[]
  readonly session: WorkspaceSessionState
}): void {
  const { store, runtimeEnvironmentId, snapshot, entries, stillOwned, session } = params
  const state = store.getState()
  if (runtimeEnvironmentId !== null) {
    // The server's layout frames are a frame-drawn workspace's only source of tabs (the session
    // skips its client-hosted browser tabs), so only mirrored workspaces hydrate from the session.
    const frameDrawn = stillOwned.filter((ws) =>
      isFrameDrawnServerWorkspace(runtimeEnvironmentId, ws)
    )
    const mirrored = stillOwned.filter((ws) => !frameDrawn.includes(ws))
    if (mirrored.length > 0) {
      hydrateScopedWorkspaces(state, mirrored, session)
    }
    if (frameDrawn.length > 0) {
      mergeNonClobberingFrameDrawnState(store, frameDrawn, stillOwned, session)
    }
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
    if (ws === state.activeWorktreeId || splitWorkspaceKeys.has(ws) || hasLivePty) {
      activeOrLiveOrSplit.push(ws)
    } else {
      unvisitedNonSplit.push(ws)
    }
  }
  if (unvisitedNonSplit.length > 0) {
    hydrateScopedWorkspaces(state, unvisitedNonSplit, session)
  }
  mergeNonClobberingFrameDrawnState(store, activeOrLiveOrSplit, stillOwned, session)
}
