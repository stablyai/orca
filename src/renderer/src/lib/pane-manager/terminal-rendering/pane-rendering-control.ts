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
  expireHiddenWebglPrewarm,
  maxRetainedHiddenWebglContexts,
  reserveHiddenWebglPrewarm,
  releaseHiddenWebglRetention,
  tryRetainHiddenPanesWebgl,
  type HiddenWebglRetentionOwner,
  type PrewarmManager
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
  | {
      mode?: 'full' | 'tab'
      preserveOrderIfRetained?: boolean
      retain?: boolean | 'spare-only'
      preferredPaneId?: number | null
    }

export function suspendPaneManagerRendering(
  owner: HiddenWebglRetentionOwner,
  livePanes: () => Iterable<ManagedPaneInternal>,
  retainHiddenWebglOnSurfaceHide: boolean | undefined,
  options?: SuspendRenderingOptions
): boolean {
  const {
    mode = 'full',
    preserveOrderIfRetained,
    retain,
    preferredPaneId
  } = typeof options === 'string' ? { mode: options } : (options ?? {})
  const spareOnly = retain === 'spare-only'
  // Floating panel disables surface-minimize retention to rebuild atlases on reopen, but keeps fast tab switching while open.
  const allowRetention =
    retain !== false && (mode === 'tab' || retainHiddenWebglOnSurfaceHide !== false)
  if (!allowRetention) {
    // Drop any prior retention entry for this owner without evicting or re-capping siblings.
    releaseHiddenWebglRetention(owner)
  }
  return suspendPaneRendering(
    livePanes(),
    allowRetention
      ? { owner, livePanes, preserveOrderIfRetained, preferredPaneId, spareOnly }
      : undefined,
    mode
  )
}

export function prewarmHiddenPaneRendering(manager: PrewarmManager): void {
  const candidates: ManagedPaneInternal[] = []
  manager.forEachInternalPane((pane) => {
    if (pane.webglAddon) {
      setWebglPaneSuspended(pane.terminal, false)
    } else if (pane.gpuRenderingEnabled && shouldUseTerminalWebgl(pane)) {
      if (pane.webglAttachmentDeferred) {
        candidates.push(pane)
      }
    } else {
      restoreDomRendererIfMissing(pane.terminal)
    }
  })
  for (const pane of reserveHiddenWebglPrewarm(manager, candidates)) {
    setWebglPaneSuspended(pane.terminal, false)
    reattachWebglIfNeeded(pane)
  }
}

export function finishHiddenPanePrewarm(manager: PrewarmManager, keepLeased: boolean): void {
  manager.forEachInternalPane((pane) => {
    pane.webglAttachmentDeferred = true
    setWebglPaneSuspended(pane.terminal, true)
    if (!pane.webglAddon && (!pane.gpuRenderingEnabled || !shouldUseTerminalWebgl(pane))) {
      disposeWebgl(pane, { detachDomRenderer: true })
    }
  })
  if (!keepLeased) {
    expireHiddenWebglPrewarm(manager)
  }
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
    preferredPaneId?: number | null
    spareOnly?: boolean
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
  // Retain recent hidden WebGL for immediate switch-back; oversized split layouts keep panes up to cap and dispose only overflow.
  const detachDomRenderer = mode === 'full'
  if (
    retention &&
    tryRetainHiddenPanesWebgl(retention.owner, retention.livePanes, {
      maxContexts: maxRetainedHiddenWebglContexts(retention.spareOnly ? 'tab' : mode),
      preserveOrderIfRetained: retention.preserveOrderIfRetained,
      detachDomOnEvict: detachDomRenderer,
      preferredPaneId: retention.preferredPaneId,
      spareOnly: retention.spareOnly
    })
  ) {
    return false
  }
  // Existing DOM siblings are skipped in tab mode above, so every pane disposed below either had WebGL (whose disposal spawns a fallback DOM renderer) or is a full hide; detach DOM in all cases.
  for (const pane of suspended) {
    if (mode === 'tab' && !pane.webglAddon) {
      continue
    }
    pane.ligaturesAddon?.clearCache?.()
    disposeWebgl(pane, { detachDomRenderer: true })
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
