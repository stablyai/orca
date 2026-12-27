import type { ManagedPane, ManagedPaneInternal } from '../pane-manager-types'
import {
  attachWebgl,
  disposeWebgl,
  shouldUseTerminalWebgl
} from '../terminal-rendering/pane-webgl-renderer'
import {
  captureScrollState,
  releaseScrollStateMarker,
  type ScrollState
} from '../terminal-scroll/pane-scroll-snapshot'
import { restoreScrollState } from '../terminal-scroll/pane-scroll'

export type ReparentReattachCallbacks = {
  getRoot: () => HTMLElement
  getPanes?: () => Map<number, ManagedPaneInternal>
  safeFit: (pane: ManagedPane) => void
  isDestroyed?: () => boolean
  requestPaneReparentFrame?: (callback: FrameRequestCallback) => void
}

type PendingPaneReparent = {
  pane: ManagedPaneInternal
  restoreWebgl: boolean
  scrollState: ScrollState | null
}

type PendingReparentBatch = {
  entries: Map<ManagedPaneInternal, PendingPaneReparent>
  scheduled: boolean
}

const pendingBatchesByRoot = new WeakMap<HTMLElement, PendingReparentBatch>()

function getOrCreateBatch(root: HTMLElement): PendingReparentBatch {
  let batch = pendingBatchesByRoot.get(root)
  if (!batch) {
    batch = { entries: new Map(), scheduled: false }
    pendingBatchesByRoot.set(root, batch)
  }
  return batch
}

export function captureFocusedElementIn(root: HTMLElement): HTMLElement | null {
  if (typeof document === 'undefined') {
    return null
  }
  const active = document.activeElement
  return active instanceof HTMLElement && root.contains(active) ? active : null
}

export function restoreFocusAfterReparent(focusedBefore: HTMLElement | null): void {
  if (
    focusedBefore &&
    focusedBefore.isConnected &&
    typeof document !== 'undefined' &&
    document.activeElement !== focusedBefore
  ) {
    focusedBefore.focus({ preventScroll: true })
  }
}

export function isPaneReparentPending(root: HTMLElement, pane: ManagedPaneInternal): boolean {
  return pendingBatchesByRoot.get(root)?.entries.has(pane) ?? false
}

/** Reset any pending reparent batch when a PaneManager is destroyed so a reused root can schedule future frames. */
export function clearPendingReparentBatch(root: HTMLElement): void {
  const batch = pendingBatchesByRoot.get(root)
  if (!batch) {
    return
  }
  pendingBatchesByRoot.delete(root)
  batch.scheduled = false
  for (const entry of batch.entries.values()) {
    entry.pane.webglReparentReattachPending = false
    if (entry.scrollState) {
      releaseScrollStateMarker(entry.scrollState)
    }
  }
  batch.entries.clear()
}

/** Dispose WebGL and snapshot scroll state once for panes about to move in the DOM, coalescing rapid moves before the reparent frame runs. */
export function preparePanesForReparent(
  root: HTMLElement,
  panes: readonly ManagedPaneInternal[]
): void {
  if (panes.length === 0) {
    return
  }
  const batch = getOrCreateBatch(root)
  for (const pane of panes) {
    const existing = batch.entries.get(pane)
    const restoreWebgl =
      (existing?.restoreWebgl ?? false) ||
      Boolean(pane.webglAddon) ||
      Boolean(pane.webglReparentReattachPending)
    const scrollState =
      existing?.scrollState ??
      (!pane.pendingSplitScrollState && pane.terminal?.buffer?.active
        ? captureScrollState(pane.terminal)
        : null)
    disposeWebgl(pane)
    pane.webglReparentReattachPending = restoreWebgl
    batch.entries.set(pane, { pane, restoreWebgl, scrollState })
  }
}

/** Coalesce reparent WebGL reattachment, fit, and scroll restoration into a single rAF per root. */
export function scheduleReparentReattach(callbacks: ReparentReattachCallbacks): void {
  const root = callbacks.getRoot()
  const batch = pendingBatchesByRoot.get(root)
  if (!batch || batch.entries.size === 0 || batch.scheduled) {
    return
  }
  batch.scheduled = true
  const requestReparentFrame =
    callbacks.requestPaneReparentFrame ??
    ((callback: FrameRequestCallback) => requestAnimationFrame(callback))

  const scheduledBatch = batch
  requestReparentFrame(() => {
    if (pendingBatchesByRoot.get(root) !== scheduledBatch) {
      return
    }
    scheduledBatch.scheduled = false
    const entries = Array.from(scheduledBatch.entries.values())
    scheduledBatch.entries.clear()

    if (callbacks.isDestroyed?.()) {
      for (const entry of entries) {
        entry.pane.webglReparentReattachPending = false
        if (entry.scrollState) {
          releaseScrollStateMarker(entry.scrollState)
        }
      }
      return
    }

    const livePanes = callbacks.getPanes?.()
    for (const { pane, restoreWebgl, scrollState } of entries) {
      pane.webglReparentReattachPending = false
      const isLive = pane.container.isConnected && (!livePanes || livePanes.get(pane.id) === pane)
      if (!isLive) {
        if (scrollState) {
          releaseScrollStateMarker(scrollState)
        }
        continue
      }
      if (
        restoreWebgl &&
        !pane.webglAddon &&
        pane.gpuRenderingEnabled &&
        !pane.webglAttachmentDeferred &&
        !pane.webglDisabledAfterContextLoss &&
        !pane.webglAttachFailedSinceRecovery &&
        shouldUseTerminalWebgl(pane)
      ) {
        attachWebgl(pane)
      }
      pane.pendingReparentScrollRestore = scrollState !== null
      try {
        callbacks.safeFit(pane)
      } finally {
        pane.pendingReparentScrollRestore = false
      }
      if (scrollState) {
        restoreScrollState(pane.terminal, scrollState)
      }
    }
  })
}
