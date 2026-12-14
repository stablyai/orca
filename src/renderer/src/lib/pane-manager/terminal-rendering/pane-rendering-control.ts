import type { ManagedPaneInternal } from '../pane-manager-types'
import {
  resumeTerminalCursorBlink,
  suspendTerminalCursorBlink
} from '../pane-focus/pane-cursor-blink-suspension'
import '../pane-layout/pane-tree-ops'
import { safeFit } from '../terminal-fit/pane-fit'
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
import { restoreDomRendererIfMissing } from './terminal-hidden-dom-renderer'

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
      suspendTerminalCursorBlink(pane.terminal)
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

export function resumePaneRendering(
  panes: Iterable<ManagedPaneInternal>,
  retentionOwner?: HiddenWebglRetentionOwner
): void {
  if (retentionOwner) {
    releaseHiddenWebglRetention(retentionOwner)
  }
  for (const pane of panes) {
    clearTerminalWebglAttachBackoff(pane)
    // Restore blink before constructing WebGL so its first frame samples the right option.
    resumeTerminalCursorBlink(pane.terminal)
    const rebuildDeferred = pane.webglRebuildDeferred === true
    pane.webglAttachmentDeferred = false
    // Reveal can retry before the next resume, so both paths share the bounded loss policy.
    clearPaneWebglContextLossForRetry(pane)
    pane.webglRebuildDeferred = false
    if (pane.webglAddon && isPaneWebglContextLost(pane)) {
      noteWindowsWebglContextLoss()
      disposeWebgl(pane)
    } else if (
      pane.webglAddon &&
      pane.terminalGpuAcceleration === 'auto' &&
      isWindowsRendererHost() &&
      !getTerminalWebglAutoDecision().allowWebgl
    ) {
      disposeWebgl(pane, { refreshDimensions: true })
    }
    if (rebuildDeferred && pane.webglAddon) {
      rebuildAttachedWebgl(pane)
      continue
    }
    reattachWebglIfNeeded(pane)
    if (!pane.webglAddon) {
      restoreDomRendererIfMissing(pane.terminal)
    }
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
