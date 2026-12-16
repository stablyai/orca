import type { ManagedPane, ManagedPaneInternal } from '../pane-manager-types'
import { resumeTerminalCursorBlink } from '../pane-focus/pane-cursor-blink-suspension'
import { isElementInVisiblePaneManager } from '../pane-manager-registry'
import { isManagedPaneDisplayNone } from '../terminal-fit/pane-display-visibility'
import { safeFit } from '../terminal-fit/pane-fit'
import { flushDeferredPaneMetricOptionsIfMeasurable } from '../terminal-fit/pane-fit-measurability'
import { isXtermInstanceDisposed } from '../terminal-output/xterm-instance-disposed'
import { getWindowParkVisible } from '../../window-activity/window-park-visibility'
import { paneIsCoveredByNativeChat } from '@/components/terminal-pane/chat/native-chat-covered-pane'
import {
  clearTerminalWebglAttachBackoff,
  disposeWebgl,
  isPaneWebglContextLost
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
import { takeCoveredDetachedPane } from './terminal-webgl-atlas-memory-rebuild'
import { repairPaneWebglCanvasDpr } from './terminal-canvas-dpr-repair'
import {
  isHiddenDomRendererDetached,
  restoreDomRendererIfMissing,
  setPaneHiddenDomPreserved
} from './terminal-hidden-dom-renderer'
import { setWebglPaneSuspended } from './terminal-webgl-hidden-canvas-release'

// Full resumes skip chat-covered panes; the cover close or a later layout reveal owns their resume.
const coveredDeferredPanes = new WeakMap<ManagedPaneInternal['terminal'], ManagedPaneInternal>()

function isDeferredPaneShown(pane: ManagedPaneInternal): boolean {
  return (
    getWindowParkVisible() &&
    isElementInVisiblePaneManager(pane.container) &&
    !isManagedPaneDisplayNone(pane) &&
    pane.container.getClientRects().length > 0
  )
}

/** Reports whether a pane was deferred during a full resume because a native chat cover hid it. */
export function hasChatCoverDeferral(terminal: ManagedPaneInternal['terminal']): boolean {
  return coveredDeferredPanes.has(terminal)
}

function resumeSinglePaneRendering(pane: ManagedPaneInternal): void {
  coveredDeferredPanes.delete(pane.terminal)
  setPaneHiddenDomPreserved(pane, false)
  clearTerminalWebglAttachBackoff(pane)
  // Restore blink before constructing WebGL so its first frame samples the right option.
  resumeTerminalCursorBlink(pane.terminal)
  const rebuildDeferred = pane.webglRebuildDeferred === true
  pane.webglAttachmentDeferred = false
  setWebglPaneSuspended(pane.terminal, false)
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

/** Full resume for one pane, parked instead while a native chat cover still hides it. */
export function resumeOrDeferPaneRendering(pane: ManagedPaneInternal): void {
  if (paneIsCoveredByNativeChat(pane)) {
    if (
      pane.webglAttachmentDeferred ||
      pane.webglRebuildDeferred ||
      pane.webglAttachFailedSinceRecovery ||
      isHiddenDomRendererDetached(pane.terminal) ||
      (pane.webglAddon && isPaneWebglContextLost(pane))
    ) {
      coveredDeferredPanes.set(pane.terminal, pane)
    }
    return
  }
  resumeSinglePaneRendering(pane)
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
