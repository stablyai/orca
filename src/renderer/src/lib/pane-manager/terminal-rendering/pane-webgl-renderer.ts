import type { WebglAddon } from '@xterm/addon-webgl'
import type { ManagedPaneInternal } from '../pane-manager-types'
import type { PaneCellMeasurement } from '../terminal-fit/read-terminal-stable-cell-size'
import { recordTerminalWebglDiagnostic } from '../../../../../shared/terminal/diagnostics/terminal-webgl-diagnostics'
import { forEachVisibleInternalPane, getLivePaneCensus } from '../pane-manager-registry'
import {
  ensureWindowsDisplayChangeWatcher,
  getTerminalWebglAutoDecision,
  noteLiveTerminalWebglContext,
  peekTerminalWebglAutoDecision,
  resetTerminalWebglAutoDecision
} from './terminal-webgl-auto-policy'
import { safeFit, safeFitAndThen } from '../terminal-fit/pane-fit'
import { setPaneFitWebglAttachHook } from '../terminal-fit/pane-fit-webgl-attach-signal'
import { restoreReleasedPaneWebglCanvas } from './terminal-canvas-dpr-repair'
import {
  observePaneWindowsWebglContextRestored,
  recordPaneWebglContextLoss
} from './pane-webgl-context-loss-policy'
import { presentPaneViewport } from './pane-viewport-present'
import { presentEmptiedCanvas } from './terminal-render-pause-release'
import {
  createHiddenWebglReleaseHooks,
  getXtermWebglCanvas,
  releaseXtermWebglContext
} from './terminal-webgl-atlas-shrink'
import {
  releaseWebglCanvasBackingWhileHidden,
  stopReleasingWebglCanvasBacking
} from './terminal-webgl-hidden-canvas-release'
import { isPaneHoldingSynchronizedFrame } from './terminal-webgl-sync-frame-scan'
import {
  canReleaseHiddenWorktreeWebglBacking,
  subscribeHiddenWorktreeSurfaceReleasable
} from './hidden-worktree-webgl-budget'

import {
  getTerminalWebglAddonConstructor,
  isTerminalWebglAddonLoadExhausted,
  primeTerminalWebglAddon,
  rearmTerminalWebglAddonLoad,
  setTerminalWebglAddonLoadHandlers
} from './terminal-webgl-addon-loader'
import { watchTerminalSymbolsFontLoad } from './terminal-symbols-font'
import {
  handleTerminalWebglAtlasPage,
  noteTerminalWebglAtlasChange,
  trackTerminalWebglAtlasPane,
  untrackTerminalWebglAtlasPane
} from './terminal-webgl-atlas-memory-rebuild'
import { requestAtlasChangeIntegrityCheck } from './terminal-webgl-atlas-change-hints'
import { verifyPaneWebglAtlasIntegrity } from './terminal-webgl-atlas-integrity'
import { isPaneAwaitingWebglAddon, panesAwaitingWebglAddon } from './pane-webgl-pending'
import {
  detachHiddenDomRenderer,
  isPaneHiddenDomPreserved,
  setPaneHiddenDomPreserved
} from './terminal-hidden-dom-renderer'

export { primeTerminalWebglAddon }

export const ENABLE_WEBGL_RENDERER = true
let suggestedRendererType: 'dom' | undefined
// Latch attach failures per pane to avoid repeated canvas/getContext allocation and stack warnings on title changes. Retry on rendering resume/GPU settings recovery; a global latch would strand unrelated panes on DOM.

type XtermWebglAddonInternals = {
  _renderer?: { _gl?: { isContextLost?: () => boolean } }
}

setTerminalWebglAddonLoadHandlers({
  onLoaded: () => {
    // Panes opened before lazy resolution retain DOM-measured grids; pair late attach with refit. attachWebgl removes its current Map entry safely during iteration.
    for (const { pane, reservation } of panesAwaitingWebglAddon.values()) {
      attachWebglAndRefit(pane, 'webgl-deferred-attach', reservation)
    }
  },
  onFailed: () => {
    // Latch loader failures like construction failures; retry at recovery boundaries, never every frame.
    const panes = Array.from(panesAwaitingWebglAddon.values(), ({ pane }) => pane)
    panesAwaitingWebglAddon.clear()
    for (const pane of panes) {
      pane.webglAttachFailedSinceRecovery = true
      // The grid was sized for WebGL cells; DOM cells are wider.
      refitAfterRendererChange(pane)
    }
  }
})

export function resetTerminalWebglSuggestion(): void {
  // GPU settings changes let auto retry after failure; pane-iterating callers clear per-pane latches.
  suggestedRendererType = undefined
  // Rearm failed addon loading at the same recovery boundary or panes stay on DOM.
  rearmTerminalWebglAddonLoad()
  resetTerminalWebglAutoDecision()
}

export function clearTerminalWebglAttachBackoff(pane: ManagedPaneInternal): void {
  pane.webglAttachFailedSinceRecovery = false
}

function handleWindowsDisplayChange(): void {
  const panes: ManagedPaneInternal[] = []
  forEachVisibleInternalPane((pane) => {
    if (pane.webglAddon && pane.terminalGpuAcceleration === 'auto') {
      panes.push(pane)
    }
  })
  if (panes.length === 0 || getTerminalWebglAutoDecision().allowWebgl) {
    return
  }
  for (const pane of panes) {
    disposeWebgl(pane, { refreshDimensions: true })
  }
}

export function shouldUseTerminalWebgl(
  pane: ManagedPaneInternal,
  options?: { allowProbe?: boolean; unknownFallback?: boolean }
): boolean {
  if (pane.terminalGpuAcceleration === 'on') {
    return true
  }
  if (pane.terminalGpuAcceleration !== 'auto' || suggestedRendererType === 'dom') {
    return false
  }
  if (options?.allowProbe === false) {
    return peekTerminalWebglAutoDecision()?.allowWebgl ?? options.unknownFallback ?? false
  }
  ensureWindowsDisplayChangeWatcher(handleWindowsDisplayChange)
  return getTerminalWebglAutoDecision().allowWebgl
}

function refreshTerminalAfterWebglAttach(pane: ManagedPaneInternal): void {
  try {
    // New WebGL canvases are empty; repaint immediately so resume/reparent/settings do not look frozen until output.
    if (!presentEmptiedCanvas(pane.terminal)) {
      pane.terminal.refresh(0, pane.terminal.rows - 1)
    }
  } catch {}
}

export function cancelPendingWebglRefresh(pane: ManagedPaneInternal): void {
  if (pane.pendingWebglRefreshRafId == null) {
    return
  }
  if (typeof globalThis.cancelAnimationFrame === 'function') {
    globalThis.cancelAnimationFrame(pane.pendingWebglRefreshRafId)
  }
  pane.pendingWebglRefreshRafId = null
}

export function isPaneWebglContextLost(pane: ManagedPaneInternal): boolean {
  try {
    const renderer = (pane.webglAddon as unknown as XtermWebglAddonInternals | null)?._renderer
    return renderer?._gl?.isContextLost?.() === true
  } catch {
    return true
  }
}

export function disposeWebgl(
  pane: ManagedPaneInternal,
  options?: { refreshDimensions?: boolean; detachDomRenderer?: boolean }
): void {
  cancelPendingWebglRefresh(pane)
  panesAwaitingWebglAddon.delete(pane.terminal)
  untrackTerminalWebglAtlasPane(pane)
  const hadWebgl = Boolean(pane.webglAddon)
  if (pane.webglAddon) {
    noteLiveTerminalWebglContext(pane.webglAddon, false)
    setPaneHiddenDomPreserved(pane, false)
    releaseXtermWebglContext(pane.webglAddon, stopReleasingWebglCanvasBacking)
    try {
      pane.webglAddon.dispose()
    } catch {}
    pane.webglAddon = null
  }
  if (pane.webglAttachmentDeferred) {
    const shouldDetach =
      options?.detachDomRenderer === true ||
      (options?.detachDomRenderer !== false && (hadWebgl || !isPaneHiddenDomPreserved(pane)))
    if (shouldDetach) {
      setPaneHiddenDomPreserved(pane, false)
      detachHiddenDomRenderer(pane.terminal)
    }
    return
  }
  if (!hadWebgl || !options?.refreshDimensions) {
    return
  }
  // Refit after teardown because DOM/WebGL cell metrics differ; otherwise Linux scrollbars desync and reflow jitters.
  pane.pendingWebglRefreshRafId = requestAnimationFrame(() => {
    pane.pendingWebglRefreshRafId = null
    try {
      // Context loss can overlap snapshot parsing; refresh after replay-aware fit makes dimensions authoritative.
      safeFitAndThen(pane, 'webgl-fallback-refresh', () => {
        pane.terminal.refresh(0, pane.terminal.rows - 1)
      })
    } catch {}
  })
}

export function markComplexScriptOutput(pane: ManagedPaneInternal): void {
  pane.hasComplexScriptOutput = true
}

export function clearWebglTextureAtlas(pane: ManagedPaneInternal): void {
  if (pane.webglDisabledAfterContextLoss) {
    return
  }
  try {
    // TUI redraws can corrupt glyph atlases without context loss; clear and repaint on reveal/focus while retaining GPU rendering.
    pane.webglAddon?.clearTextureAtlas()
  } catch {}
}

export function resetWebglTextureAtlas(pane: ManagedPaneInternal): void {
  clearWebglTextureAtlas(pane)
  presentPaneViewport(pane)
}

function refitAfterRendererChange(pane: ManagedPaneInternal): void {
  // DOM-measured grids differ from WebGL’s floored device-cell widths, leaving narrow PTYs/gutters. Refit next frame after renderer remeasurement, never reenter the running fit.
  if (typeof globalThis.requestAnimationFrame !== 'function') {
    return
  }
  pane.pendingWebglRefreshRafId = globalThis.requestAnimationFrame(() => {
    pane.pendingWebglRefreshRafId = null
    try {
      safeFit(pane)
    } catch {}
  })
}

/** Pair every late attach with refit to replace DOM-measured dimensions. */
function attachWebglAndRefit(
  pane: ManagedPaneInternal,
  diagnosticKind: string,
  reservation?: 'prewarm'
): void {
  attachWebgl(pane, reservation)
  if (pane.webglAddon) {
    recordTerminalWebglDiagnostic(diagnosticKind, { paneId: pane.id })
  }
  // Also after a failed attach, as the grid was sized for WebGL cells; a parked pane refits once the addon loads.
  if (!isPaneAwaitingWebglAddon(pane)) {
    refitAfterRendererChange(pane)
  }
}

function canAttachPaneWebgl(pane: ManagedPaneInternal): boolean {
  return (
    pane.gpuRenderingEnabled &&
    !pane.webglDisabledAfterContextLoss &&
    !pane.webglAttachFailedSinceRecovery &&
    shouldUseTerminalWebgl(pane, { allowProbe: false })
  )
}

/** A DOM renderer standing in for WebGL has wider cells; fitting with them sends the PTY a width it then loses. */
export function paneCellMeasurement(pane: ManagedPaneInternal): PaneCellMeasurement {
  // Hidden fits generally do not resize the PTY. Keep its grid through policy changes and prewarm.
  if (pane.webglAttachmentDeferred && pane.lastFitUsedWebgl !== undefined) {
    if (pane.lastFitUsedWebgl) {
      return 'hidden-webgl'
    }
    return pane.webglAddon ? 'prewarm' : 'dom'
  }
  if (pane.webglAddon) {
    return 'webgl'
  }
  return canAttachPaneWebgl(pane) && !isTerminalWebglAddonLoadExhausted() ? 'pending-webgl' : 'dom'
}

export function attachWebglAfterFitIfMissing(pane: ManagedPaneInternal): void {
  // Successful fits let measurable DOM-stuck panes heal after missed reveal or transient fallback; honor actual attach-failure latches until recovery boundaries.
  if (
    !pane.webglAddon &&
    !pane.webglAttachmentDeferred &&
    !pane.webglReparentReattachPending &&
    canAttachPaneWebgl(pane)
  ) {
    attachWebglAndRefit(pane, 'webgl-fit-attach')
  }
}

setPaneFitWebglAttachHook(attachWebglAfterFitIfMissing)

export function attachWebgl(pane: ManagedPaneInternal, reservation?: 'prewarm'): void {
  pane.webglReparentReattachPending = false
  if (
    !ENABLE_WEBGL_RENDERER ||
    !pane.gpuRenderingEnabled ||
    (pane.webglAttachmentDeferred && !reservation) ||
    pane.webglDisabledAfterContextLoss ||
    pane.webglAttachFailedSinceRecovery ||
    !shouldUseTerminalWebgl(pane)
  ) {
    // Dispose before nulling; leaked addons paint stale frames while atlas recovery/reattach/diagnostics incorrectly treat them as DOM.
    disposeWebgl(pane, { refreshDimensions: true })
    return
  }
  disposeWebgl(pane)
  // Only WebGL atlases cache glyphs drawn before the face loads; DOM panes repaint on their own.
  watchTerminalSymbolsFontLoad()
  const WebglAddonConstructor = getTerminalWebglAddonConstructor()
  if (!WebglAddonConstructor) {
    // Opening before lazy resolution parks here; the load continuation attaches, with the fit hook as backstop.
    panesAwaitingWebglAddon.set(pane.terminal, { pane, reservation })
    void primeTerminalWebglAddon()
    return
  }
  let webglAddon: WebglAddon | null = null
  try {
    webglAddon = new WebglAddonConstructor()
    const addon = webglAddon
    addon.onContextLoss(() => {
      console.warn(
        '[terminal] WebGL context lost for pane',
        pane.id,
        '— falling back to DOM renderer'
      )
      // Context loss proves an atlas wipe rather than missed repaint. Record it with census counts because GPU death affects all panes and crash crumbs coalesce.
      const census = getLivePaneCensus()
      const lossesInWindow = recordPaneWebglContextLoss(pane)
      recordTerminalWebglDiagnostic('webgl-context-loss', {
        paneId: pane.id,
        lossesInWindow,
        livePanes: census.panes,
        livePaneManagers: census.managers
      })
      // Use DOM until resume/settled reveal; the shared loss window bounds unstable retries.
      pane.webglDisabledAfterContextLoss = true
      disposeWebgl(pane, { refreshDimensions: true })
    })
    addon.onAddTextureAtlasCanvas((page) => handleTerminalWebglAtlasPage(page, pane))
    addon.onChangeTextureAtlas(() => {
      noteTerminalWebglAtlasChange(pane)
      requestAtlasChangeIntegrityCheck(pane, addon)
    })
    pane.terminal.loadAddon(addon)
    pane.webglAddon = addon
    trackTerminalWebglAtlasPane(pane)
    const canvas = getXtermWebglCanvas(addon)
    if (canvas) {
      observePaneWindowsWebglContextRestored(canvas, pane, addon, (target) =>
        disposeWebgl(target, { refreshDimensions: true })
      )
      // Why: active and prewarmed hidden worktrees keep their backing; other hidden ones release GPU surfaces after 30s.
      releaseWebglCanvasBackingWhileHidden(
        canvas,
        () => {
          const hiddenSurface = pane.container.closest('[data-worktree-surface-hidden]')
          return hiddenSurface === null || canReleaseHiddenWorktreeWebglBacking(hiddenSurface)
        },
        (devicePixelSize) => restoreReleasedPaneWebglCanvas(pane, devicePixelSize),
        {
          ...createHiddenWebglReleaseHooks(addon),
          isSynchronizedFrameActive: () => isPaneHoldingSynchronizedFrame(pane),
          isVisible: () => pane.container.closest('[data-worktree-surface-hidden]') === null
        },
        pane.terminal,
        (onReleasable) => {
          const hiddenSurface = pane.container.closest('[data-worktree-surface-hidden]')
          return hiddenSurface
            ? subscribeHiddenWorktreeSurfaceReleasable(hiddenSurface, onReleasable)
            : null
        }
      )
    }
    refreshTerminalAfterWebglAttach(pane)
  } catch (err) {
    if (pane.terminalGpuAcceleration === 'auto') {
      // One failed auto attach keeps new auto panes on DOM until GPU settings change.
      suggestedRendererType = 'dom'
    }
    pane.webglAttachFailedSinceRecovery = true
    console.warn('[terminal] WebGL unavailable for pane', pane.id, '— using DOM renderer:', err)
    untrackTerminalWebglAtlasPane(pane)
    releaseXtermWebglContext(webglAddon, stopReleasingWebglCanvasBacking)
    try {
      webglAddon?.dispose()
    } catch {}
    pane.webglAddon = null
    return
  }
  if (pane.webglAddon === webglAddon && webglAddon) {
    noteLiveTerminalWebglContext(webglAddon, true)
  }
  // Outside the try: a new renderer uploads the whole shared atlas, and a failed check must not latch DOM.
  verifyPaneWebglAtlasIntegrity(pane, 'attach')
}
