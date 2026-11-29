// Layout-owner windows draw main’s locally owned, held workspaces; paired servers remain mirror-owned. Local tab changes stay drawn until main answers (layout-owner-drawn-tab-holds). Records frames apply binding/title deltas directly and rebuild other changed workspaces from store. Startup/reopen/new/whole workspaces use full save/Loader builds (E2a/E2b).

import { showFramePatch, withMovedTabsSelected } from '@/store/slices/tabs/moved-tab-selection'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  applyLayoutFrame,
  EMPTY_WORKSPACE_LAYOUT_CACHE,
  type WorkspaceLayoutCache
} from '@/store/workspace-layout/workspace-layout-cache'

import { terminalLayoutsPatch } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import {
  layoutHoldsBoundPane,
  onWorkspaceStartsDrawing
} from './workspace-layout-frame-drawn-workspaces'
import type { TerminalTabTitleUpdate } from '@/store/terminals/tabs/presentation/terminal-tab-title-batch'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { liveTitleUpdates } from './workspace-layout-frame-changes'
import { terminalLayoutsWithFramePaneTrees } from './workspace-layout-frame-pane-trees'
import { framePaneFactsShown, showFramePaneStarts } from './workspace-layout-frame-pane-starts'
import { layoutFrameFlushPatch, type LayoutFrameBuildPatch } from './workspace-layout-frame-builds'
import { layoutFrameSourceHolds } from './layout-frame-source-holds'
import { heldTabGroupFocus } from '../intents/held-tab-group-follow'
import { shownContentRekeyPatch } from '../intents/layout-owner-content-rekeys'
import { provideLayoutFrameWorkspaces } from './layout-frame-workspaces'
import {
  collectFlushCandidates,
  markWorkspacesShown,
  markWorkspacesUnshown,
  noteWorkspaceLayoutFrame,
  pendingWorkspaceChanges,
  syncUnshownKeys,
  type PendingWorkspaceChanges
} from './workspace-layout-frame-pending'
import { notifyLayoutFrameApplied } from '../testing/workspace-layout-frame-apply-observer'
import { createRemovedWorkspaces } from './workspace-layout-frame-removed'
import {
  provideLayoutFrameTerminalPanes,
  type LayoutFrameTerminalQueries
} from './layout-frame-terminal-panes'
import { onTabPaneTreeRedraw } from '../intents/layout-owner-pane-tree-holds'
import type { MovedTabSelection } from '../intents/layout-owner-pane-intents'
import { onDrawnTabsRedraw } from '../intents/layout-owner-drawn-tab-holds'
import { panePaintGate } from './layout-frame-pane-paint'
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
  let cache: WorkspaceLayoutCache = EMPTY_WORKSPACE_LAYOUT_CACHE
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
  const paint = panePaintGate(() => flushQueued && flush())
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
      cache,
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
    const state = store.getState()
    const layoutsBefore = state.terminalLayoutsByTabId
    const drawn = source.draws(state)
    const rowFieldsTaken = new Map<string, Partial<TerminalTab>>()
    const holds = layoutFrameSourceHolds(source, rowFieldsTaken)
    const changed: string[] = []
    const fullBuilt: string[] = []
    const workspaceBuilt: string[] = []
    const rebound = new Map<string, ReadonlySet<string>>()
    const titleUpdates: TerminalTabTitleUpdate[] = []
    const candidates = collectFlushCandidates(cache, shown, unshown, pending)
    for (const key of candidates) {
      const layout = cache[key]
      if (!layout) {
        shown.delete(key)
        unshown.delete(key)
        continue
      }
      const changes = pending.get(key)
      if (!drawn(key)) {
        // Frames the window did not draw: its next draw takes the full build.
        if (changes) {
          shown.delete(key)
          unshown.add(key)
        }
        continue
      }
      if (shown.has(key) && !changes) {
        unshown.delete(key)
        continue
      }
      changed.push(key)
      if (!shown.has(key)) {
        fullBuilt.push(key)
      } else if (changes?.rebuild) {
        workspaceBuilt.push(key)
      } else if (changes) {
        titleUpdates.push(
          ...liveTitleUpdates(
            changes.titled,
            layout,
            (tabId) => state.terminalLayoutsByTabId[tabId]?.activeLeafId
          )
        )
        if (changes.rebound.size > 0) {
          rebound.set(key, changes.rebound)
        }
      }
    }
    pending.clear()
    removed.takeInto(cache, (source.owns ?? source.draws)(state), workspaceBuilt)
    // One update: a move's or rename's content rekeys with the frame that shows it.
    const rekeyed = shownContentRekeyPatch(state, cache)
    const base: AppState = { ...state, ...rekeyed }
    const builtKeys = [...fullBuilt, ...workspaceBuilt]
    const builds = { fullBuilt, workspaceBuilt, rebound }
    const patch = layoutFrameFlushPatch(base, cache, builds, holds)
    // The flush's builds mark their own records full resync; rekeys keep their writers' provenance.
    show({ ...rekeyed, ...patch }, builtKeys)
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
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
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
        selectTakenMovedTabs
      })
    }
    followHeldTabs()
    paint.afterFlush(layoutsBefore, store.getState().terminalLayoutsByTabId)
  }

  const scheduleFlush = (): void => {
    if (live && !flushQueued) {
      flushQueued = true
      // Coalesces the frames of one task; after added panes, of everything until they paint.
      if (!paint.waiting()) {
        queueMicrotask(flush)
      }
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
    const before = cache
    cache = applyLayoutFrame(cache, frame)
    removed.noteFrame(before, cache, frame, shown)
    noteWorkspaceLayoutFrame(pending, shown, unshown, before, cache, frame, snapshotReceived)
    if (frame.type === 'snapshot') {
      snapshotReceived = true
      live = started
    }
    scheduleFlush()
  }

  const stream = openLayoutFrameStream(
    source,
    receive,
    (open) => {
      streamOpen = open
    },
    paint.afterShown
  )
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
      Object.entries(cache).flatMap(([key, layout]) =>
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
          streamOpen ? cache[worktreeId] : undefined
        )
      }
      // Before its snapshot, the snapshot starts it; a stream that ends first leaves restore's.
      live = snapshotReceived
      // A re-run restore rebuilt the slices, so every workspace is shown again.
      shown.clear()
      removed.clear()
      syncUnshownKeys(cache, shown, unshown)
      flush()
    },
    receive,
    release: () => {
      shown.clear()
      removed.clear()
      syncUnshownKeys(cache, shown, unshown)
    },
    redraw: (keys) => {
      markWorkspacesUnshown(cache, shown, unshown, keys)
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
      source.draws(store.getState())(worktreeId) && layoutHoldsBoundPane(cache[worktreeId], pane),
    // A closed stream's cache is frozen: main may have closed the tab since.
    terminalTab: (worktreeId, tabId) =>
      streamOpen
        ? cache[worktreeId]?.tabs.find((tab) => tab.kind === 'terminal' && tab.entityId === tabId)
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
