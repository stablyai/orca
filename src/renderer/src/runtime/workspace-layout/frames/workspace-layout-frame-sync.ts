// Layout-owner windows draw main’s locally owned, held workspaces; paired servers remain mirror-owned. Local tab changes stay drawn until main answers (layout-owner-drawn-tab-holds). Records frames apply binding/title deltas directly and rebuild other changed workspaces from store. Startup/reopen/new/whole workspaces use full save/Loader builds.

import {
  showFramePatch,
  withFramePatchSelections,
  type FramePatchSelectionsTaken
} from '@/store/slices/tabs/moved-tab-selection'
import { useAppStore } from '@/store/index'
import { createDraftOverlay } from '@/store/status-transaction/draft-overlay'
import type { AppState } from '@/store/types'
import { FLOATING_TERMINAL_WORKTREE_ID as FLOATING } from '#shared/workspace/identity/floating-workspace-id'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { createFrameClosedTerminalTabs } from '@/store/workspace-layout/frames/frame-closed-terminal-tabs'
import { MutableWorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'

import {
  layoutHoldsBoundPane,
  onWorkspaceStartsDrawing
} from './workspace-layout-frame-drawn-workspaces'
import type { WorkspaceLayoutChangeFrame } from '#shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { framePaneTreesPatch } from './workspace-layout-frame-pane-trees'
import { reconcileFramePanes } from './mounted-pane-tree-reconcilers'
import { recoverLatePaneDrafts } from './frame-moved-terminal-panes'
import { framePaneFactsShown, framePaneStartsPatch } from './workspace-layout-frame-pane-starts'
import {
  applyFlushWithHeldDragEnds,
  restoreHeldDragEndsForFlush
} from './workspace-layout-frame-drag-end'
import {
  hasPatchKeys,
  layoutFrameFlushPatch,
  createLocalPaneRetirementTracker,
  type LayoutFrameBuildPatch
} from './workspace-layout-frame-builds'
import { createDrawnFilesElsewhere } from './drawn-files-elsewhere'
import { frameWorkspaceIdentity, layoutFrameSourceHolds } from './layout-frame-source-holds'
import { settleGivenFiles } from '@/runtime/window-ownership/files-given-away'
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
import { keepMissingTexts, createRemovedWorkspaces } from './workspace-layout-frame-removed'
import * as terminalFrames from './layout-frame-terminal-panes'
import { onTabPaneTreeRedraw } from '../intents/layout-owner-pane-tree-holds'
import { onDrawnTabsRedraw } from '../intents/layout-owner-drawn-tab-holds'
import { shownLiveTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import { forgetDroppedLiveTitles, frameTitleChanges } from './frame-title-changes'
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

export type WorkspaceLayoutFrameSync = terminalFrames.LayoutFrameTerminalQueries & {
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
  const removed = createRemovedWorkspaces(store)
  /** Workspace key → what its records frames changed since the last flush. */
  const pending = new Map<string, PendingWorkspaceChanges>()
  const drawnElsewhere = createDrawnFilesElsewhere()
  let started = false
  let live = false
  let snapshotReceived = false
  let flushQueued = false
  let streamOpen = true
  const isLocalSource = source.target.kind === 'local' && !source.subscribeParams?.environmentId
  const closedTabs = isLocalSource ? createFrameClosedTerminalTabs() : null
  const localRetirements = isLocalSource ? createLocalPaneRetirementTracker() : null
  // Workspaces needing pane trees after a build or skipped held-tab update.
  let paneTreeKeys = new Set<string>()
  const paneStartsShown = framePaneFactsShown()

  let selectionsTaken: FramePatchSelectionsTaken[] = []
  const show = (patch: LayoutFrameBuildPatch, keys: readonly string[], before: AppState): void => {
    const closes = closedTabs?.take(before, cacheStore.current)
    const notice = removed.noticeTexts(before, patch)
    selectionsTaken.push(showFramePatch(store, { ...patch, ...closes, ...notice }, keys, before))
  }
  const resetDrawn = (clear = localRetirements?.reset): void => {
    shown.clear()
    removed.clear()
    drawnElsewhere.clear()
    clear?.()
    syncUnshownKeys(cacheStore.current, shown, unshown)
  }

  const identityOf = (key: string) => frameWorkspaceIdentity(source, store.getState(), key)

  const flush = (): void => {
    flushQueued = false
    selectionsTaken = []
    if (!live) {
      pending.clear()
      removed.clear()
      return
    }
    const cache = cacheStore.current
    const kept = keepMissingTexts(store, pending.keys(), cache)
    const renamed = isLocalSource ? removed.renamedPatch(kept, cache) : {}
    const state = hasPatchKeys(renamed) ? { ...kept, ...renamed } : kept
    const drawn = source.draws(state)
    const rowFieldsTaken = new Map<string, Partial<TerminalTab>>()
    drawnElsewhere.forgetUndrawn(drawn)
    localRetirements?.pruneUndrawn(pending.keys(), drawn)
    const redrawsFloating =
      removed.has(FLOATING) || ((pending.has(FLOATING) || unshown.has(FLOATING)) && drawn(FLOATING))
    const flushed = classifyFlushWorkspaces(cache, shown, unshown, pending, drawn)
    const { changed, fullBuilt, workspaceBuilt, rebound } = flushed
    removed.takeInto(cache, (source.owns ?? source.draws)(state), workspaceBuilt)
    const holds = layoutFrameSourceHolds(
      source,
      state,
      rowFieldsTaken,
      drawnElsewhere,
      redrawsFloating
    )
    // One update: a move's or rename's content rekeys with the frame that shows it.
    const rekeyed = { ...renamed, ...shownContentRekeyPatch(state, cache) }
    const { heldDrags, base, restoredDrag } = restoreHeldDragEndsForFlush(
      state,
      hasPatchKeys(rekeyed) ? { ...state, ...rekeyed } : state,
      changed,
      cache
    )
    const titleLayer = shownLiveTitleStore(store)
    const titles = frameTitleChanges(titleLayer)
    const retiredLocalPtyIds = streamOpen
      ? localRetirements?.observe(cache, changed, holds, state)
      : undefined
    const patch = layoutFrameFlushPatch(
      base,
      cache,
      { fullBuilt, workspaceBuilt, rebound, titles, retiredLocalPtyIds },
      holds
    )
    const builtKeys = [...fullBuilt, ...workspaceBuilt]
    const paneStarts = framePaneStartsPatch(base, changed, cache, paneStartsShown)
    const observedApply =
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isLayoutFrameApplyObserved()
    const liveTitles = observedApply ? liveTitlesAcrossFlush(store) : null
    markWorkspacesShown(cache, shown, unshown, paneTreeKeys, builtKeys)
    // Pane trees fold into the same store write when the stream is open.
    const trees = streamOpen
      ? framePaneTreesPatch(
          hasPatchKeys(patch) ? createDraftOverlay(base, patch) : base,
          cache,
          paneTreeKeys,
          drawn
        )
      : { patch: {}, waiting: paneTreeKeys }
    paneTreeKeys = trees.waiting
    const treePatch = trees.patch
    // A write that throws midway leaves nothing known.
    drawnElsewhere.forget(builtKeys)
    applyFlushWithHeldDragEnds(heldDrags, () => {
      show({ ...rekeyed, ...restoredDrag, ...patch, ...treePatch, ...paneStarts }, builtKeys, base)
    })
    drawnElsewhere.noteDrawn(builtKeys, cache, holds.hostIdOf)
    settleGivenFiles(
      builtKeys,
      identityOf,
      (key, filePath) => !cache[key]?.editorFiles.some((file) => file.filePath === filePath)
    )
    source.onFlushed?.(builtKeys)
    const after = store.getState()
    if (titles.updates.length > 0) {
      store.getState().updateTabTitles(titles.updates)
    }
    forgetDroppedLiveTitles(titleLayer, titles)
    // Run after the apply check: the focus is the user's selection, not the frame's.
    const followHeldTabs = heldTabGroupFocus(base, store, builtKeys, holds.held)
    // Closed-stream cache is frozen: draw local command answers now; other changes wait for reopened snapshot.
    if (streamOpen && observedApply) {
      const selectTakenMovedTabs = (nextState: AppState) =>
        withFramePatchSelections(nextState, selectionsTaken)
      notifyLayoutFrameApplied({
        before: base,
        after: store.getState(),
        ...(titles.updates.length === 0 && titles.dropped.length === 0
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
        ...(retiredLocalPtyIds ? { retiredLocalPtyIds } : {}),
        selectTakenMovedTabs,
        ...(liveTitles ? { liveTitles } : {})
      })
    }
    followHeldTabs()
    reconcileFramePanes(base, after, cache, changed, streamOpen)
    closedTabs?.retire(store, base)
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
        localRetirements?.released(key)
        pendingWorkspaceChanges(pending, key).rebuild = true
      }
    }
    scheduleFlush()
  }

  const receive = (frame: WorkspaceLayoutChangeFrame): void => {
    const previous = cacheStore.apply(frame)
    const after = cacheStore.current
    closedTabs?.noteFrame(frame, previous, after)
    localRetirements?.noteFrame(frame)
    cacheOracle?.verify(after, frame)
    removed.noteFrame(previous, after, shown)
    drawnElsewhere.forget([...previous.keys()].filter((key) => !Object.hasOwn(after, key)))
    settleGivenFiles(
      previous.keys(),
      identityOf,
      (key, filePath) => after[key]?.filesInOtherWindows?.includes(filePath) === true
    )
    noteWorkspaceLayoutFrame(pending, shown, unshown, previous, after, frame, snapshotReceived)
    if (frame.type === 'snapshot') {
      snapshotReceived = true
      live = started
    }
    scheduleFlush()
  }

  const stream = openLayoutFrameStream(source, receive, (open) => {
    streamOpen = open
    if (!open) {
      localRetirements?.clearPending()
    }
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
    const owners = cacheStore.workspacesWithTabEntity(tabId)
    cacheOracle?.verifyTabEntityOwners(cacheStore.current, tabId, owners)
    rebuildWorkspaces(owners)
  })

  // Draw main-only workspace on first visit or activation seeds a duplicate instead of finding CLI-started tabs.
  const stopHeldWorkspacesListener = onWorkspaceStartsDrawing(
    store,
    source.draws,
    () => (unshown.size === 0 ? [] : [...unshown]),
    () => streamOpen && scheduleFlush()
  )

  const liveStore = () => live && streamOpen && store.getState()
  const stopDraftRecovery = recoverLatePaneDrafts(cacheStore, shown, liveStore)
  let stopWorkspaceReader = (): void => {}
  return {
    start: () => {
      started = true
      // A closed stream's cache is frozen: main may have changed the workspace since. Only this
      // window's own main provides it; a paired server's stream would replace it with its own.
      if (isLocalSource) {
        stopWorkspaceReader = provideLayoutFrameWorkspaces((worktreeId) =>
          streamOpen ? cacheStore.get(worktreeId) : undefined
        )
      }
      // Before its snapshot, the snapshot starts it; a stream that ends first leaves restore's.
      live = snapshotReceived
      // A re-run restore rebuilt the slices, so every workspace is shown again.
      resetDrawn(localRetirements?.clearDrawn)
      flush()
    },
    receive,
    release: () => resetDrawn(),
    redraw: (keys) => {
      const redrawn = [...keys]
      drawnElsewhere.forget(redrawn)
      markWorkspacesUnshown(cacheStore.current, shown, unshown, redrawn)
      if (streamOpen) {
        scheduleFlush()
      }
    },
    close: () => {
      live = false
      localRetirements?.reset()
      stopWorkspaceReader()
      stopDraftRecovery()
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
    terminalFrames.provideLayoutFrameTerminalPanes(startupFrames)
  }
  startupFrames.start()
}
