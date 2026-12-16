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
  resetWebglTextureAtlas,
  shouldUseTerminalWebgl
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
  createSyncFramePredicate,
  maxRetainedHiddenWebglContexts,
  releaseHiddenWebglRetention,
  tryRetainHiddenPanesWebgl,
  type HiddenWebglRetentionOwner
} from './terminal-webgl-hidden-retention'
import {
  isHiddenDomRendererDetached,
  restoreDomRendererIfMissing,
  setPaneHiddenDomPreserved
} from './terminal-hidden-dom-renderer'
import { setWebglPaneSuspended } from './terminal-webgl-hidden-canvas-release'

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

export type SuspendRenderingOptions =
  | 'full'
  | 'tab'
  | { mode?: 'full' | 'tab'; preserveOrderIfRetained?: boolean }

export function suspendPaneManagerRendering(
  owner: HiddenWebglRetentionOwner,
  livePanes: () => Iterable<ManagedPaneInternal>,
  retainHiddenWebglOnSurfaceHide: boolean | undefined,
  options?: SuspendRenderingOptions
): boolean {
  const mode = typeof options === 'string' ? options : (options?.mode ?? 'full')
  const preserveOrderIfRetained =
    typeof options === 'object' ? options.preserveOrderIfRetained : undefined
  // Floating panel disables surface-minimize retention to rebuild atlases on reopen, but keeps fast tab switching while open.
  const allowRetention = mode === 'tab' || retainHiddenWebglOnSurfaceHide !== false
  if (!allowRetention) {
    // Drop any tab-switch retention entry so minimized owners cannot linger in the LRU.
    releaseHiddenWebglRetention(owner)
  }
  return suspendPaneRendering(
    livePanes(),
    allowRetention ? { owner, livePanes, preserveOrderIfRetained } : undefined,
    mode
  )
}

export function resumePaneManagerRendering(
  panes: Iterable<ManagedPaneInternal>,
  owner: HiddenWebglRetentionOwner,
  mode: 'full' | 'light' = 'full'
): void {
  if (mode === 'light') {
    resumeLightTabPaneRendering(panes, owner)
    return
  }
  resumePaneRendering(panes, owner)
}

export function suspendPaneRendering(
  panes: Iterable<ManagedPaneInternal>,
  retention?: {
    owner: HiddenWebglRetentionOwner
    livePanes: () => Iterable<ManagedPaneInternal>
    preserveOrderIfRetained?: boolean
  },
  mode: 'full' | 'tab' = 'full'
): boolean {
  const suspended = Array.from(panes)
  const hasWebgl = suspended.some((pane) => Boolean(pane.webglAddon))
  // Blur both suspension branches: opacity:0 startup probes can retain focus even though display:none/inert normally blur and disposal stops blink.
  for (const pane of suspended) {
    pane.webglAttachmentDeferred = true
    if (mode === 'full') {
      setPaneHiddenDomPreserved(pane, false)
      pane.ligaturesAddon?.clearCache?.()
    }
    if (mode === 'tab' && !pane.webglAddon) {
      // Preserve DOM panes across tab switches: display:none/inert handles blur without triggering DomRenderer.handleBlur() over DEC-2026 frames.
      setPaneHiddenDomPreserved(pane, true)
      continue
    }
    setPaneHiddenDomPreserved(pane, false)
    pane.terminal.blur()
    setWebglPaneSuspended(pane.terminal, true)
    // Full hide parks cursorBlink for opacity:0 probes; tab switches rely on blur() so WebGL avoids an option-change cell-model rebuild.
    if (mode === 'full' && pane.webglAddon) {
      suspendTerminalCursorBlink(pane.terminal)
    }
  }
  if (mode === 'tab' && !hasWebgl) {
    return false
  }
  // Retain recent hidden WebGL for immediate switch-back; evicted/over-cap owners dispose.
  const isSync = createSyncFramePredicate()
  const detachDomRenderer = mode === 'full'
  const retentionOptions = {
    maxContexts: maxRetainedHiddenWebglContexts(mode),
    preserveOrderIfRetained: retention?.preserveOrderIfRetained,
    detachDomOnEvict: detachDomRenderer,
    isSync
  }
  if (
    retention &&
    tryRetainHiddenPanesWebgl(retention.owner, retention.livePanes, retentionOptions)
  ) {
    return false
  }
  // For oversized/rejected owners, dispose ordinary panes (and only excess sync panes above cap) so synchronized frames retain within budget.
  // Existing DOM siblings are skipped in tab mode above, so every pane disposed below either had WebGL (whose disposal spawns a fallback DOM renderer) or is a full hide; detach DOM in all cases.
  const disposeRejectedPane = (pane: ManagedPaneInternal): void => {
    pane.ligaturesAddon?.clearCache?.()
    disposeWebgl(pane, { detachDomRenderer: true })
  }
  if (retention && suspended.some((pane) => isSync(pane))) {
    let remainingWebgl = 0
    for (const pane of suspended) {
      if (isSync(pane)) {
        if (pane.webglAddon) {
          remainingWebgl += 1
        }
        continue
      }
      if (mode === 'tab' && !pane.webglAddon) {
        continue
      }
      disposeRejectedPane(pane)
    }
    const { maxContexts } = retentionOptions
    if (remainingWebgl > maxContexts) {
      let excess = remainingWebgl - maxContexts
      for (const pane of suspended) {
        if (excess <= 0) {
          break
        }
        if (pane.webglAddon) {
          disposeRejectedPane(pane)
          excess -= 1
        }
      }
    }
    if (tryRetainHiddenPanesWebgl(retention.owner, retention.livePanes, retentionOptions)) {
      return false
    }
  }
  for (const pane of suspended) {
    if (mode === 'tab' && !pane.webglAddon) {
      continue
    }
    disposeRejectedPane(pane)
  }
  return true
}

/** Pre-paint layout hook: remove newly visible owner from LRU before hide effects run and clear suspension before ResizeObserver restores canvases. */
export function preparePanesForVisibleLayout(
  forEachPane: (visit: (pane: ManagedPaneInternal) => boolean | void) => boolean,
  retentionOwner: HiddenWebglRetentionOwner
): void {
  releaseHiddenWebglRetention(retentionOwner)
  forEachPane((pane) => {
    setWebglPaneSuspended(pane.terminal, false)
  })
}

export function canLightResumePaneRendering(
  forEachPane: (visit: (pane: ManagedPaneInternal) => boolean | void) => boolean
): boolean {
  return !forEachPane((pane) => {
    if (pane.webglRebuildDeferred) {
      return true
    }
    if (pane.webglAddon) {
      return isPaneWebglContextLost(pane)
    }
    if (isHiddenDomRendererDetached(pane.terminal)) {
      return true
    }
    return (
      pane.gpuRenderingEnabled &&
      !pane.webglDisabledAfterContextLoss &&
      !pane.webglAttachFailedSinceRecovery &&
      shouldUseTerminalWebgl(pane)
    )
  })
}

export function resumeLightTabPaneRendering(
  panes: Iterable<ManagedPaneInternal>,
  retentionOwner: HiddenWebglRetentionOwner
): void {
  releaseHiddenWebglRetention(retentionOwner)
  for (const pane of panes) {
    setPaneHiddenDomPreserved(pane, false)
    pane.webglAttachmentDeferred = false
    setWebglPaneSuspended(pane.terminal, false)
    resumeTerminalCursorBlink(pane.terminal)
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
