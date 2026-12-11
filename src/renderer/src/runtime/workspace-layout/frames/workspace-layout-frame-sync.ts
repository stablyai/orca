// Layout-owner windows draw main’s locally owned, held workspaces; paired servers remain mirror-owned. Local tab changes stay drawn until main answers (layout-owner-drawn-tab-holds). Records frames apply binding/title deltas directly and rebuild other changed workspaces from store. Startup/reopen/new/whole workspaces use full save/Loader builds (E2a/E2b).

import { showFramePatch, withMovedTabsSelected } from '@/store/slices/tabs/moved-tab-selection'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { MutableWorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'

import { terminalLayoutsPatch } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import {
  layoutHoldsBoundPane,
  onWorkspaceStartsDrawing
} from './workspace-layout-frame-drawn-workspaces'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { terminalLayoutsWithFramePaneTrees } from './workspace-layout-frame-pane-trees'
import { framePaneFactsShown, showFramePaneStarts } from './workspace-layout-frame-pane-starts'
import {
  hasPatchKeys,
  layoutFrameFlushPatch,
  type LayoutFrameBuildPatch
} from './workspace-layout-frame-builds'
import { layoutFrameSourceHolds } from './layout-frame-source-holds'
import { heldTabGroupFocus } from '../intents/held-tab-group-follow'
import { shownContentRekeyPatch } from '../intents/layout-owner-content-rekeys'
import { provideLayoutFrameWorkspaces } from './layout-frame-workspaces'
import {
  classifyFlushWorkspaces,
  markWorkspacesShown,
  markWorkspacesUnshown,
  noteWorkspaceLayoutFrame,
  pendingWorkspaceChanges,
  syncUnshownKeys,
  type PendingWorkspaceChanges
} from './workspace-layout-frame-pending'
import {
  isLayoutFrameApplyObserved,
  notifyLayoutFrameApplied
} from '../testing/workspace-layout-frame-apply-observer'
import { liveTitlesAcrossFlush } from '../testing/frame-apply-live-titles'
import { createRendererLayoutCacheOracle } from '../testing/renderer-open-files-oracle-harness'
import { createRemovedWorkspaces } from './workspace-layout-frame-removed'
import {
  provideLayoutFrameTerminalPanes,
  type LayoutFrameTerminalQueries
} from './layout-frame-terminal-panes'
import { onTabPaneTreeRedraw } from '../intents/layout-owner-pane-tree-holds'
import type { MovedTabSelection } from '../intents/layout-owner-pane-intents'
import { onDrawnTabsRedraw } from '../intents/layout-owner-drawn-tab-holds'
import {
  LOCAL_LAYOUT_FRAMES,
  openLayoutFrameStream,
  type LayoutFrameSource
} from './layout-frame-stream'

type FrameSyncStore = {
  getState: () => AppState
  setState: (patch: Partial<AppState>) => void
  subscribe: (listener: (state: AppState) => void) => () => void
}

export type WorkspaceLayoutFrameSync = LayoutFrameTerminalQueries & {
  /** Shows every workspace the frames own once the snapshot is in, then keeps them current. */
  start: () => void
  close: () => void
  /** A frame this window made from what it already holds (a paired server's new handles). */
  receive: (frame: WorkspaceLayoutChangeFrame) => void
  /** These workspaces have just started drawing from frames: each takes the full build. */
  redraw: (keys: Iterable<string>) => void
  /** The frames stopped drawing every workspace: the next draw of each takes the full build. */
  release: () => void
}

export function openWorkspaceLayoutFrameSync(
  store: FrameSyncStore,
  source: LayoutFrameSource = LOCAL_LAYOUT_FRAMES
): WorkspaceLayoutFrameSync {
  const cacheStore = new MutableWorkspaceLayoutCache()
  const cacheOracle =
    import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'
      ? createRendererLayoutCacheOracle()
      : null
  /** Workspaces the store shows from frames; any other the frames draw takes a full build. */
  const shown = new Set<string>()
  /** Workspaces present in `cache` that are not yet in `shown`, avoiding full-cache scans per flush. */
  const unshown = new Set<string>()
  /** Shown workspaces main removed since the last flush. */
  const removed = createRemovedWorkspaces()
  /** Workspace key → what its records frames changed since the last flush. */
  const pending = new Map<string, PendingWorkspaceChanges>()
  let started = false
  let live = false
  let snapshotReceived = false
  let flushQueued = false
  let streamOpen = true
  // Workspaces needing pane trees after a build or skipped held-tab update.
  let paneTreeKeys = new Set<string>()
  const paneStartsShown = framePaneFactsShown()

  /** The moved tabs' selections this flush's writes took. */
  let selectionsTaken: MovedTabSelection[] = []
  const show = (patch: LayoutFrameBuildPatch, rebuiltWorkspaces?: readonly string[]): void => {
    selectionsTaken.push(...showFramePatch(store, patch, rebuiltWorkspaces))
  }

  // Pane trees show at once; only a tab the window's own pane command holds waits.
  const showPaneTrees = (state: AppState): Partial<AppState> => {
    const shownTrees = terminalLayoutsWithFramePaneTrees(
      state.terminalLayoutsByTabId,
      cacheStore.current,
      paneTreeKeys,
      source.draws(state)
    )
    paneTreeKeys = shownTrees.waiting
    const treePatch = terminalLayoutsPatch(state, shownTrees.layouts)
    show(treePatch)
    return treePatch
  }

  const flush = (): void => {
    flushQueued = false
    selectionsTaken = []
    if (!live) {
      pending.clear()
      removed.clear()
      return
    }
    const cache = cacheStore.current
    const state = store.getState()
    const drawn = source.draws(state)
    const rowFieldsTaken = new Map<string, Partial<TerminalTab>>()
    const holds = layoutFrameSourceHolds(source, rowFieldsTaken)
    const { changed, fullBuilt, workspaceBuilt, rebound, titleUpdates } = classifyFlushWorkspaces(
      cache,
      shown,
      unshown,
      pending,
      drawn,
      (tabId) => state.terminalLayoutsByTabId[tabId]?.activeLeafId
    )
    removed.takeInto(cache, (source.owns ?? source.draws)(state), workspaceBuilt)
    // One update: a move's or rename's content rekeys with the frame that shows it.
    const rekeyed = shownContentRekeyPatch(state, cache)
    const hasRekeys = hasPatchKeys(rekeyed)
    const base: AppState = hasRekeys ? { ...state, ...rekeyed } : state
    const builtKeys = [...fullBuilt, ...workspaceBuilt]
    const builds = { fullBuilt, workspaceBuilt, rebound }
    const patch = layoutFrameFlushPatch(base, cache, builds, holds)
    // Builds name the keys and rows they changed (chained after the rekeys), as rekeys do.
    // Before the flush writes any title: the oracle's full build reads the layer as it stood.
    const liveTitles =
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isLayoutFrameApplyObserved()
        ? liveTitlesAcrossFlush(store)
        : null
    show(hasRekeys ? { ...rekeyed, ...patch } : patch, builtKeys)
    if (titleUpdates.length > 0) {
      store.getState().updateTabTitles(titleUpdates)
    }
    showFramePaneStarts(store, changed, cache, paneStartsShown)
    // Run after the apply check: the focus is the user's selection, not the frame's.
    const followHeldTabs = heldTabGroupFocus(base, store, builtKeys, holds.held)
    markWorkspacesShown(cache, shown, unshown, paneTreeKeys, builtKeys)
    // Closed-stream cache is frozen: draw local command answers now; other changes wait for reopened snapshot.
    if (!streamOpen) {
      followHeldTabs()
      return
    }
    const treePatch = paneTreeKeys.size > 0 ? showPaneTrees(store.getState()) : {}
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isLayoutFrameApplyObserved()
    ) {
      const selectTakenMovedTabs = (nextState: AppState) =>
        withMovedTabsSelected(nextState, selectionsTaken)
      notifyLayoutFrameApplied({
        before: base,
        after: store.getState(),
        ...(titleUpdates.length === 0
          ? { applied: selectTakenMovedTabs({ ...base, ...patch, ...treePatch }) }
          : {}),
        cache,
        changed,
        fullBuilt,
        workspaceBuilt,
        rowFieldsTaken,
        held: holds.held,
        hidesHosted: holds.hidesHosted,
        bindsRows: holds.bindsRows,
        selectTakenMovedTabs,
        ...(liveTitles ? { liveTitles } : {})
      })
    }
    followHeldTabs()
  }

  const scheduleFlush = (): void => {
    if (live && !flushQueued) {
      flushQueued = true
      // Coalesces the frames of one task.
      queueMicrotask(flush)
    }
  }

  // A released tab shows main's copy: its workspace builds from the cache again.
  const rebuildWorkspaces = (keys: Iterable<string>): void => {
    for (const key of keys) {
      if (shown.has(key)) {
        pendingWorkspaceChanges(pending, key).rebuild = true
      }
    }
    scheduleFlush()
  }

  const receive = (frame: WorkspaceLayoutChangeFrame): void => {
    const previous = cacheStore.apply(frame)
    const after = cacheStore.current
    cacheOracle?.verify(after, frame)
    removed.noteFrame(previous, after, shown)
    noteWorkspaceLayoutFrame(pending, shown, unshown, previous, after, frame, snapshotReceived)
    if (frame.type === 'snapshot') {
      snapshotReceived = true
      live = started
    }
    scheduleFlush()
  }

  const stream = openLayoutFrameStream(source, receive, (open) => {
    streamOpen = open
  })
  const stopHeldTabsListener = onDrawnTabsRedraw((workspaces) => {
    if (streamOpen) {
      rebuildWorkspaces(workspaces)
    }
  })
  // Against the store: the window may have drawn over main's tree for this tab since.
  const stopReleaseListener = onTabPaneTreeRedraw((tabId) => {
    // Closed-stream cache is frozen: draw local command answers now; other changes wait for reopened snapshot.
    if (!streamOpen) {
      return
    }
    rebuildWorkspaces(
      Object.entries(cacheStore.current).flatMap(([key, layout]) =>
        layout.tabs.some((tab) => tab.entityId === tabId) ? [key] : []
      )
    )
  })

  // Draw main-only workspace on first visit or activation seeds a duplicate instead of finding CLI-started tabs.
  const stopHeldWorkspacesListener = onWorkspaceStartsDrawing(
    store,
    source.draws,
    () => (unshown.size === 0 ? [] : [...unshown]),
    () => streamOpen && scheduleFlush()
  )

  let stopWorkspaceReader = (): void => {}
  return {
    start: () => {
      started = true
      // A closed stream's cache is frozen: main may have changed the workspace since. Only this
      // window's own main provides it; a paired server's stream would replace it with its own.
      if (source.target.kind === 'local') {
        stopWorkspaceReader = provideLayoutFrameWorkspaces((worktreeId) =>
          streamOpen ? cacheStore.get(worktreeId) : undefined
        )
      }
      // Before its snapshot, the snapshot starts it; a stream that ends first leaves restore's.
      live = snapshotReceived
      // A re-run restore rebuilt the slices, so every workspace is shown again.
      shown.clear()
      removed.clear()
      syncUnshownKeys(cacheStore.current, shown, unshown)
      flush()
    },
    receive,
    release: () => {
      shown.clear()
      removed.clear()
      syncUnshownKeys(cacheStore.current, shown, unshown)
    },
    redraw: (keys) => {
      markWorkspacesUnshown(cacheStore.current, shown, unshown, keys)
      if (streamOpen) {
        scheduleFlush()
      }
    },
    close: () => {
      live = false
      stopWorkspaceReader()
      stopHeldWorkspacesListener()
      stopHeldTabsListener()
      stopReleaseListener()
      stream.close()
    },
    // Only a pane flush draws: the same workspaces it shows.
    holdsTerminalPane: (worktreeId, pane) =>
      source.draws(store.getState())(worktreeId) &&
      layoutHoldsBoundPane(cacheStore.get(worktreeId), pane),
    // A closed stream's cache is frozen: main may have closed the tab since.
    terminalTab: (worktreeId, tabId) =>
      streamOpen
        ? cacheStore
            .get(worktreeId)
            ?.tabs.find((tab) => tab.kind === 'terminal' && tab.entityId === tabId)
        : undefined
  }
}

let startupFrames: WorkspaceLayoutFrameSync | null = null

/** After restore: the window's one layout stream shows the frames' workspaces from now on. */
export function showStartupLayoutFrames(): void {
  // Kept for the document's life: a local stream ends only with main, and a re-run boot reuses it.
  if (!startupFrames) {
    startupFrames = openWorkspaceLayoutFrameSync(useAppStore)
    provideLayoutFrameTerminalPanes(startupFrames)
  }
  startupFrames.start()
}
