import type { AppState } from '@/store/types'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { syncRuntimeGraph, setTrailingGraphSyncScheduler } from './graph-publication'
import { graphState, RUNTIME_GRAPH_SYNC_COALESCE_MS } from './graph-state'
import { subscribeMountedTerminalTabChanges } from '../hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { onPaneFitSucceeded } from '@/lib/pane-manager/terminal-fit/pane-fit-webgl-attach-signal'
import {
  getCachedTerminalGroupGridSizes,
  invalidateTerminalGroupGridSizes,
  shouldRecheckTerminalGroupGridSizesOnPaneFit,
  trackTerminalGroupGridSizeObserver
} from './terminal-group-grid-sizes'
export function setRuntimeGraphStoreStateGetter(getter: (() => AppState) | null): void {
  graphState.getStoreState = getter
}

export function setRuntimeGraphSyncEnabled(enabled: boolean): void {
  graphState.syncEnabled = enabled
  if (!enabled) {
    graphState.syncPendingAfterFlight = false
    clearScheduledRuntimeGraphSync()
    return
  }
  scheduleRuntimeGraphSync()
}

let gridSizeRecheckTimer: ReturnType<typeof setTimeout> | null = null

function clearGridSizeRecheck(): void {
  if (gridSizeRecheckTimer !== null) {
    clearTimeout(gridSizeRecheckTimer)
    gridSizeRecheckTimer = null
  }
}

function scheduleDeferredGridSizeRecheck(pane: ManagedPane): void {
  const state = graphState.getStoreState?.()
  const hasPublishedGrid =
    graphState.publishedTerminalGroupGridSizesKey !== '' &&
    graphState.publishedTerminalGroupGridSizesKey !== 'null'
  if (
    hasPublishedGrid &&
    state &&
    !shouldRecheckTerminalGroupGridSizesOnPaneFit(
      pane,
      state.settings?.terminalFontSize ?? 14,
      state.settings
    )
  ) {
    return
  }
  invalidateTerminalGroupGridSizes()
  if (!graphState.syncEnabled || gridSizeRecheckTimer !== null) {
    return
  }
  gridSizeRecheckTimer = setTimeout(() => {
    gridSizeRecheckTimer = null
    if (graphState.syncEnabled) {
      scheduleRuntimeGraphSyncIfGroupGridSizesChanged()
    }
  }, RUNTIME_GRAPH_SYNC_COALESCE_MS)
}

function clearScheduledRuntimeGraphSync(): void {
  clearGridSizeRecheck()
  if (graphState.syncTimer !== null) {
    clearTimeout(graphState.syncTimer)
    graphState.syncTimer = null
  }
  graphState.syncScheduled = false
}

export function scheduleRuntimeGraphSync(): void {
  if (!graphState.syncEnabled || graphState.syncScheduled) {
    return
  }
  if (graphState.syncInFlight) {
    graphState.syncPendingAfterFlight = true
    return
  }
  graphState.syncScheduled = true
  // Collapse separate title/status tasks into one coalesced graph publication.
  graphState.syncTimer = setTimeout(() => {
    graphState.syncTimer = null
    graphState.syncScheduled = false
    void runRuntimeGraphSync()
  }, RUNTIME_GRAPH_SYNC_COALESCE_MS)
}

/** Republishes the graph only when the grid a new tab would get in some group changed. */
export function scheduleRuntimeGraphSyncIfGroupGridSizesChanged(): void {
  invalidateTerminalGroupGridSizes()
  const state = graphState.getStoreState?.()
  if (!state) {
    return
  }
  const sizes = getCachedTerminalGroupGridSizes(
    state.settings?.terminalFontSize ?? 14,
    state.settings
  )
  if (JSON.stringify(sizes ?? null) !== graphState.publishedTerminalGroupGridSizesKey) {
    scheduleRuntimeGraphSync()
  }
}

/** A tab group body resized (window, divider, sidebar): its group's grid may have changed. */
export function observeTabGroupBodyGridSize(body: HTMLElement): () => void {
  const insideWorkbench = body.closest('[data-terminal-workbench-container]') !== null
  trackTerminalGroupGridSizeObserver(1, insideWorkbench)
  const observer = new ResizeObserver(scheduleRuntimeGraphSyncIfGroupGridSizesChanged)
  observer.observe(body)
  let active = true
  return () => {
    if (!active) {
      return
    }
    active = false
    observer.disconnect()
    trackTerminalGroupGridSizeObserver(-1, insideWorkbench)
  }
}

async function runRuntimeGraphSync(): Promise<void> {
  if (graphState.syncInFlight) {
    graphState.syncPendingAfterFlight = true
    return
  }
  clearGridSizeRecheck()
  graphState.syncInFlight = true
  try {
    await syncRuntimeGraph()
  } finally {
    graphState.syncInFlight = false
    if (graphState.syncPendingAfterFlight) {
      graphState.syncPendingAfterFlight = false
      scheduleRuntimeGraphSync()
    }
  }
}

setTrailingGraphSyncScheduler(scheduleRuntimeGraphSync)
onPaneFitSucceeded(scheduleDeferredGridSizeRecheck)
subscribeMountedTerminalTabChanges(() => {
  invalidateTerminalGroupGridSizes()
  scheduleRuntimeGraphSync()
})
