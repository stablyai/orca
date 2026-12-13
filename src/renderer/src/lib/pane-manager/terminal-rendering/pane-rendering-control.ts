import type { ManagedPane, ManagedPaneInternal } from '../pane-manager-types'
import {
  resumeTerminalCursorBlink,
  suspendTerminalCursorBlink
} from '../pane-focus/pane-cursor-blink-suspension'
import '../pane-layout/pane-tree-ops'
import { isManagedPaneDisplayNone } from '../terminal-fit/pane-display-visibility'
import { safeFit } from '../terminal-fit/pane-fit'
import { flushDeferredPaneMetricOptionsIfMeasurable } from '../terminal-fit/pane-fit-measurability'
import {
  attachWebgl,
  clearTerminalWebglAttachBackoff,
  disposeWebgl,
  isPaneWebglContextLost,
  markComplexScriptOutput,
  clearWebglTextureAtlas,
  resetWebglTextureAtlas
} from './pane-webgl-renderer'
import {
  getTerminalWebglAutoDecision,
  isWindowsRendererHost,
  noteWindowsWebglContextLoss
} from './terminal-webgl-auto-policy'
import { presentPaneViewport } from './pane-viewport-present'
import {
  clearPaneWebglContextLossForRetry,
  rebuildAttachedWebgl,
  reattachWebglIfNeeded
} from './pane-webgl-reattach'
import {
  releaseHiddenWebglRetention,
  tryRetainHiddenPanesWebgl,
  type HiddenWebglRetentionOwner
} from './terminal-webgl-hidden-retention'
import { paneIsCoveredByNativeChat } from '@/components/terminal-pane/chat/native-chat-covered-pane'
import { isElementInVisiblePaneManager } from '../pane-manager-registry'
import { isXtermInstanceDisposed } from '../terminal-output/xterm-instance-disposed'
import { getWindowParkVisible } from '../../window-activity/window-park-visibility'
import { takeCoveredDetachedPane } from './terminal-webgl-atlas-memory-rebuild'
import { repairPaneWebglCanvasDpr } from './terminal-canvas-dpr-repair'
import { restoreDomRendererIfMissing } from './terminal-hidden-dom-renderer'

const coveredDeferredPanes = new WeakMap<ManagedPaneInternal['terminal'], ManagedPaneInternal>()

function isDeferredPaneShown(pane: ManagedPaneInternal): boolean {
  return (
    getWindowParkVisible() &&
    isElementInVisiblePaneManager(pane.container) &&
    !isManagedPaneDisplayNone(pane) &&
    pane.container.getClientRects().length > 0
  )
}

export function setPaneGpuRenderingState(
  panes: Map<number, ManagedPaneInternal>,
  paneId: number,
  enabled: boolean
): void {
  const pane = panes.get(paneId)
  // Titles re-send the same policy on every update; attach and refit only on a change.
  if (!pane || pane.gpuRenderingEnabled === enabled) {
    return
  }
  pane.gpuRenderingEnabled = enabled
  if (!enabled) {
    disposeWebgl(pane, { refreshDimensions: true })
    return
  }
  if (pane.webglAttachmentDeferred || pane.webglDisabledAfterContextLoss) {
    return
  }
  if (!pane.webglAddon) {
    attachWebgl(pane)
    safeFit(pane)
  }
}

export function markPaneComplexScriptOutput(
  panes: Map<number, ManagedPaneInternal>,
  paneId: number
): void {
  const pane = panes.get(paneId)
  if (pane) {
    markComplexScriptOutput(pane)
  }
}

export function suspendPaneRendering(
  panes: Iterable<ManagedPaneInternal>,
  retention?: {
    owner: HiddenWebglRetentionOwner
    livePanes: () => Iterable<ManagedPaneInternal>
  }
): void {
  const suspended = Array.from(panes)
  // Blur both suspension branches: opacity:0 startup probes can retain focus even though display:none/inert normally blur and disposal stops blink.
  for (const pane of suspended) {
    pane.webglAttachmentDeferred = true
    pane.terminal.blur()
    pane.ligaturesAddon?.clearCache?.()
    // Live WebGL needs blink suspension; DOM blink stops on blur without rewriting xterm's stylesheet.
    if (pane.webglAddon) {
      suspendTerminalCursorBlink(pane.terminal, 'visibility')
    }
  }
  // Retain recent hidden WebGL for immediate switch-back; evicted/over-cap owners dispose.
  if (retention && tryRetainHiddenPanesWebgl(retention.owner, retention.livePanes)) {
    return
  }
  for (const pane of suspended) {
    disposeWebgl(pane)
  }
}

function resumeSinglePaneRendering(pane: ManagedPaneInternal): void {
  coveredDeferredPanes.delete(pane.terminal)
  clearTerminalWebglAttachBackoff(pane)
  // Restore blink before constructing WebGL so its first frame samples the right option.
  resumeTerminalCursorBlink(pane.terminal, 'visibility')
  const rebuildDeferred = pane.webglRebuildDeferred === true
  pane.webglAttachmentDeferred = false
  // Reveal can retry before the next resume, so both paths share the bounded loss policy.
  clearPaneWebglContextLossForRetry(pane)
  pane.webglRebuildDeferred = false
  if (pane.webglAddon) {
    const contextLost = isPaneWebglContextLost(pane)
    if (contextLost) {
      noteWindowsWebglContextLoss()
    }
    if (
      pane.terminalGpuAcceleration === 'auto' &&
      isWindowsRendererHost() &&
      !getTerminalWebglAutoDecision().allowWebgl
    ) {
      disposeWebgl(pane, { refreshDimensions: true })
      if (!pane.webglAddon) {
        restoreDomRendererIfMissing(pane.terminal)
      }
      return
    }
    if (contextLost) {
      disposeWebgl(pane)
    }
  }
  if (rebuildDeferred && pane.webglAddon) {
    rebuildAttachedWebgl(pane)
    return
  }
  reattachWebglIfNeeded(pane)
  if (!pane.webglAddon) {
    restoreDomRendererIfMissing(pane.terminal)
  }
}

export function resumePaneRendering(
  panes: Iterable<ManagedPaneInternal>,
  retentionOwner?: HiddenWebglRetentionOwner
): void {
  if (retentionOwner) {
    releaseHiddenWebglRetention(retentionOwner)
  }
  for (const pane of panes) {
    if (paneIsCoveredByNativeChat(pane)) {
      coveredDeferredPanes.set(pane.terminal, pane)
      continue
    }
    resumeSinglePaneRendering(pane)
  }
}

/** Resumes rendering for a pane deferred or detached under a chat cover once the cover closes while shown. */
export function restoreWebglAfterChatCover(terminal: ManagedPaneInternal['terminal']): void {
  const deferredPane = coveredDeferredPanes.get(terminal)
  // Always drain atlas-rebuild cover tracking so a concurrent worktree deferral cannot leave a stale entry.
  const detachedPane = takeCoveredDetachedPane(terminal)
  const targetPane = deferredPane ?? detachedPane
  if (!targetPane) {
    return
  }
  if (isXtermInstanceDisposed(targetPane.terminal) || !targetPane.container.isConnected) {
    coveredDeferredPanes.delete(terminal)
    return
  }
  if (!isDeferredPaneShown(targetPane)) {
    coveredDeferredPanes.set(terminal, targetPane)
    return
  }
  resumeSinglePaneRendering(targetPane)
}

/** Fits a pane after layout reveal, resuming first if a chat-cover deferral was parked while hidden. */
export function fitRevealedLayoutPane(pane: ManagedPane): void {
  const deferred = coveredDeferredPanes.get(pane.terminal)
  if (!deferred) {
    safeFit(pane)
    return
  }
  if (isXtermInstanceDisposed(deferred.terminal) || !deferred.container.isConnected) {
    coveredDeferredPanes.delete(pane.terminal)
    return
  }
  if (paneIsCoveredByNativeChat(deferred) || !isDeferredPaneShown(deferred)) {
    return
  }
  resumeSinglePaneRendering(deferred)
  safeFit(deferred)
  flushDeferredPaneMetricOptionsIfMeasurable(deferred)
  if (repairPaneWebglCanvasDpr(deferred) !== 'released') {
    presentPaneViewport(deferred)
  }
}

export function resetPaneWebglTextureAtlases(panes: Iterable<ManagedPaneInternal>): void {
  for (const pane of panes) {
    resetWebglTextureAtlas(pane)
  }
}

export function clearPaneWebglTextureAtlases(panes: Iterable<ManagedPaneInternal>): void {
  for (const pane of panes) {
    clearWebglTextureAtlas(pane)
  }
}

export function presentPaneViewports(panes: Iterable<ManagedPaneInternal>): void {
  for (const pane of panes) {
    presentPaneViewport(pane)
  }
}
