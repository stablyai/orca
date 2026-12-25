import { terminalLinkTooltipPlacement } from './terminal-input/terminal-link-tooltip-placement'
import type { ManagedPaneInternal } from './pane-manager-types'
import { safeFit } from './terminal-fit/pane-fit'
import {
  attachPaneFitResizeObserver,
  detachPaneFitResizeObserver
} from './terminal-fit/pane-fit-resize-observer'
import { clearPendingSplitScrollRestore } from './terminal-scroll/pane-split-scroll'
import { cancelDeferredScrollRestore } from './terminal-scroll/pane-scroll'
import { activateOrcaTerminalUnicodeProvider } from '../../../../shared/terminal/appearance/terminal-unicode-provider'
import { attachTerminalMouseWheelMultiplier } from './terminal-input/pane-terminal-mouse-wheel'
import { attachTerminalScrollIntentTracking } from './terminal-scroll/terminal-scroll-intent-dom-tracking'
import {
  installTerminalLinkifierHoverResetOnMouseLeave,
  installTerminalLinkifierHoverResetOnWindowBlur
} from './terminal-input/terminal-linkifier-hover-reset-on-mouseleave'
import { installTerminalLinkifierHoverResetOnWrite } from './terminal-input/terminal-linkifier-hover-reset-on-write'
import { attachDomRendererFocusClassSync } from './pane-focus/pane-dom-focus-class-sync'
import { attachDomBlockFill } from './terminal-rendering/terminal-dom-block-fill'
import { installCompletedFramePresent } from './terminal-rendering/terminal-completed-frame-present'
import { detachHiddenDomRenderer } from './terminal-rendering/terminal-hidden-dom-renderer'
import {
  attachWebgl,
  cancelPendingWebglRefresh,
  disposeWebgl,
  isPaneWebglContextLost
} from './terminal-rendering/pane-webgl-renderer'
import { isWindowsRendererHost } from './terminal-rendering/terminal-webgl-auto-policy'
import { isTerminalWebglBackingReleased } from './terminal-rendering/terminal-webgl-hidden-canvas-release'
import { rebuildAttachedWebgl } from './terminal-rendering/pane-webgl-reattach'
import { configureLazyArabicShapingJoiner } from './terminal-rendering/terminal-arabic-shaping-joiner'
import {
  getTerminalLigaturesAddonConstructor,
  primeTerminalLigaturesAddon,
  rearmTerminalLigaturesAddonLoad,
  setTerminalLigaturesAddonLoadHandlers
} from './terminal-rendering/terminal-ligatures-addon-loader'
import { attachInlineImages, detachInlineImages } from './terminal-rendering/pane-inline-images'
import { installTerminalImeCandidateAnchor } from './terminal-input/terminal-ime-candidate-anchor'
import { cancelPendingTerminalViewportPresents } from './terminal-rendering/pane-viewport-present'
import { releaseReplayGuardsForDisposedTerminal } from '@/components/terminal-pane/snapshots/replay-guard'

import './pane-dom-creation'

/** Open after DOM insertion; named options prevent silently swapped adjacent booleans. */
export function openTerminal(
  pane: ManagedPaneInternal,
  // Named rather than positional: two adjacent optional booleans swap silently.
  { ligatures = false, inlineImages = false }: { ligatures?: boolean; inlineImages?: boolean } = {}
): void {
  const {
    terminal,
    container,
    xtermContainer,
    linkTooltip,
    terminalTuiScrollSensitivity,
    fitAddon,
    unicode11Addon,
    webLinksAddon
  } = pane

  terminal.open(xtermContainer)
  // Pane-level tooltips reach the true corner; terminal.element sits inside xterm padding.
  container.appendChild(linkTooltip)
  terminal.loadAddon(terminalLinkTooltipPlacement(linkTooltip))

  // WebGL must load after open(). SearchAddon and SerializeAddon load lazily on first access.
  terminal.loadAddon(fitAddon)
  terminal.loadAddon(unicode11Addon)
  terminal.loadAddon(webLinksAddon)
  attachTerminalMouseWheelMultiplier(terminal, {
    getTuiMouseWheelMultiplier: terminalTuiScrollSensitivity
  })
  pane.terminalScrollIntentDisposable = attachTerminalScrollIntentTracking(
    terminal,
    xtermContainer,
    pane.leafId
  )
  // Invalidate hover cache on output so streamed links under a stationary pointer relink on its next move.
  pane.linkifierHoverResetDisposable = installTerminalLinkifierHoverResetOnWrite(terminal)
  pane.linkifierMouseLeaveResetDisposable = installTerminalLinkifierHoverResetOnMouseLeave(
    terminal,
    linkTooltip
  )
  pane.linkifierWindowBlurResetDisposable = installTerminalLinkifierHoverResetOnWindowBlur(
    terminal,
    linkTooltip
  )

  // Activate Unicode v11 before every restore/write path: xterm bakes widths into cells, and default v6 mismeasures CJK/emoji/ZWJ into broken glyphs.
  activateOrcaTerminalUnicodeProvider(terminal)

  // Any joiner scans the whole grid each repaint; register lazily before the first live/replayed RTL parse.
  pane.arabicShapingJoinerCleanup = configureLazyArabicShapingJoiner(
    terminal,
    () => pane.webglAddon != null
  )

  pane.imeCandidateAnchorCleanup = installTerminalImeCandidateAnchor(terminal)

  pane.focusClassSyncCleanup = attachDomRendererFocusClassSync(terminal.element)
  pane.domBlockFillCleanup = attachDomBlockFill(terminal)
  // Unmeasured on Windows, where native panes already keep open synchronized frames out of xterm.
  if (!isWindowsRendererHost()) {
    pane.completedFramePresentDisposable = installCompletedFramePresent(
      terminal,
      () =>
        pane.webglAddon != null &&
        !pane.webglAttachmentDeferred &&
        !isPaneWebglContextLost(pane) &&
        !isTerminalWebglBackingReleased(terminal)
    )
  }

  // Configure the first atlas with ligatures instead of immediately rebuilding it.
  if (ligatures) {
    attachLigatures(pane)
  }
  // Deferred attachment restores Orca's DA1 handler after the addon registers its own.
  if (inlineImages) {
    attachInlineImages(pane)
  }
  if (pane.gpuRenderingEnabled) {
    attachWebgl(pane)
  } else if (pane.webglAttachmentDeferred) {
    detachHiddenDomRenderer(pane.terminal)
  }

  attachPaneFitResizeObserver(pane)

  if (pane.pendingInitialFitRafId != null) {
    cancelAnimationFrame(pane.pendingInitialFitRafId)
  }
  pane.pendingInitialFitRafId = requestAnimationFrame(() => {
    pane.pendingInitialFitRafId = null
    safeFit(pane)
  })
}

const panesAwaitingLigaturesAddon = new Set<ManagedPaneInternal>()

setTerminalLigaturesAddonLoadHandlers({
  onLoaded: () => {
    for (const pane of panesAwaitingLigaturesAddon) {
      try {
        attachLigatures(pane)
      } catch (err) {
        panesAwaitingLigaturesAddon.delete(pane)
        console.warn('[terminal] deferred ligatures attach failed for pane', pane.id, err)
      }
    }
  }
})

export function disposeLigatures(pane: ManagedPaneInternal): void {
  panesAwaitingLigaturesAddon.delete(pane)
  if (pane.ligaturesAddon) {
    try {
      pane.ligaturesAddon.dispose()
    } catch {}
    pane.ligaturesAddon = null
  }
}

export function attachLigatures(pane: ManagedPaneInternal): void {
  if (pane.ligaturesAddon) {
    return
  }
  const LigaturesAddonConstructor = getTerminalLigaturesAddonConstructor()
  if (!LigaturesAddonConstructor) {
    panesAwaitingLigaturesAddon.add(pane)
    void primeTerminalLigaturesAddon()
    return
  }
  panesAwaitingLigaturesAddon.delete(pane)
  try {
    const ligaturesAddon = new LigaturesAddonConstructor()
    pane.terminal.loadAddon(ligaturesAddon)
    pane.ligaturesAddon = ligaturesAddon
    // Recompute existing glyph runs when ligatures are enabled after rendering, including Settings toggles.
    if (!pane.webglAttachmentDeferred) {
      pane.terminal.refresh(0, pane.terminal.rows - 1)
    }
    // WebGL samples font features at atlas creation; rebuild after enabling ligatures so GPU cells reflect them.
    rebuildAttachedWebgl(pane)
  } catch (err) {
    console.warn('[terminal] ligatures addon failed to attach for pane', pane.id, err)
    pane.ligaturesAddon = null
  }
}

export function setLigaturesEnabled(pane: ManagedPaneInternal, enabled: boolean): void {
  if (enabled) {
    rearmTerminalLigaturesAddonLoad()
    attachLigatures(pane)
  } else {
    const hadLigatures = pane.ligaturesAddon !== null
    disposeLigatures(pane)
    if (hadLigatures) {
      // Disposed ligatures remain baked into the WebGL atlas; rebuild for immediate non-ligated rendering.
      rebuildAttachedWebgl(pane)
    }
  }
}

export function disposePane(
  pane: ManagedPaneInternal,
  panes: Map<number, ManagedPaneInternal>
): void {
  cancelPendingTerminalViewportPresents(pane.terminal)
  if (pane.pendingInitialFitRafId != null) {
    cancelAnimationFrame(pane.pendingInitialFitRafId)
    pane.pendingInitialFitRafId = null
  }
  cancelPendingWebglRefresh(pane)
  detachPaneFitResizeObserver(pane)
  if (pane.panePointerDownHandler) {
    pane.container.removeEventListener('pointerdown', pane.panePointerDownHandler)
    pane.panePointerDownHandler = null
  }
  if (pane.paneMouseEnterHandler) {
    pane.container.removeEventListener('mouseenter', pane.paneMouseEnterHandler)
    pane.paneMouseEnterHandler = null
  }
  pane.paneDragCleanup?.()
  pane.paneDragCleanup = null
  pane.focusClassSyncCleanup?.()
  pane.focusClassSyncCleanup = null
  pane.domBlockFillCleanup?.()
  pane.domBlockFillCleanup = null
  pane.completedFramePresentDisposable?.dispose()
  pane.completedFramePresentDisposable = null
  pane.terminalScrollIntentDisposable?.dispose()
  pane.terminalScrollIntentDisposable = null
  pane.mouseEncodingTrackerDisposable?.dispose()
  pane.mouseEncodingTrackerDisposable = null
  pane.linkifierHoverResetDisposable?.dispose()
  pane.linkifierHoverResetDisposable = null
  pane.linkifierMouseLeaveResetDisposable?.dispose()
  pane.linkifierMouseLeaveResetDisposable = null
  pane.linkifierWindowBlurResetDisposable?.dispose()
  pane.linkifierWindowBlurResetDisposable = null
  // Deregister the RTL shaping joiner: terminal.dispose() below does not.
  try {
    pane.arabicShapingJoinerCleanup?.()
  } catch {}
  pane.arabicShapingJoinerCleanup = null
  pane.imeCandidateAnchorCleanup?.()
  pane.imeCandidateAnchorCleanup = null
  try {
    clearPendingSplitScrollRestore(pane)
  } catch {}
  try {
    // Fit retries own markers/frames independently of split restoration; release both before terminal disposal.
    cancelDeferredScrollRestore(pane.terminal)
  } catch {}
  disposeLigatures(pane)
  // Detach pending and live image addons before terminal teardown, including their canvases/parser handlers.
  detachInlineImages(pane)
  pane.webglReparentReattachPending = false
  pane.pendingReparentScrollRestore = false
  disposeWebgl(pane)
  if (pane.disposeLazyAddons) {
    pane.disposeLazyAddons()
  } else {
    try {
      pane.searchAddon.dispose()
    } catch {}
    try {
      pane.serializeAddon.dispose()
    } catch {}
  }
  try {
    pane.unicode11Addon.dispose()
  } catch {}
  try {
    pane.webLinksAddon.dispose()
  } catch {}
  try {
    pane.fitAddon.dispose()
  } catch {}
  try {
    // Drop renderer selection state before a recovery remount replaces the surface.
    pane.terminal.clearSelection()
  } catch {}
  try {
    pane.terminal.dispose()
  } catch {}
  releaseReplayGuardsForDisposedTerminal(pane.terminal)
  panes.delete(pane.id)
}
