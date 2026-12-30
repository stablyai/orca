import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { ManagedPaneInternal } from '@/lib/pane-manager/pane-manager-types'
import type { ScrollState } from '@/lib/pane-manager/terminal-scroll/pane-scroll-snapshot'
import { resetAndRefreshAllTerminalWebglAtlases } from '@/lib/pane-manager/pane-manager-registry'
import {
  flushTerminalOutput,
  requestTerminalBacklogRecovery
} from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import {
  enforceTerminalCurrentScrollIntent,
  getTerminalScrollIntentKind,
  syncTerminalScrollIntentFromViewport
} from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import { getActiveDomRenderer } from '@/lib/pane-manager/terminal-rendering/terminal-hidden-dom-renderer'
import { shouldUseTerminalWebgl } from '@/lib/pane-manager/terminal-rendering/pane-webgl-renderer'
import {
  isTerminalLinkifierHoverActive,
  resetTerminalLinkifierHoverState
} from '@/lib/pane-manager/terminal-input/terminal-linkifier-hover-reset'
import { focusActivePane } from '../../input/focus/mounted-pane-focus'
import { useAppStore } from '@/store/index'
import { auditPaneWeightParity } from '@/lib/pane-manager/render-health/terminal-render-desync-weight-probe'
import { flushDeferredPaneMetricOptionsIfMeasurable } from '@/lib/pane-manager/terminal-fit/pane-fit-measurability'
import { repairPaneWebglCanvasDpr } from '@/lib/pane-manager/terminal-rendering/terminal-canvas-dpr-repair'
import { presentPaneViewport } from '@/lib/pane-manager/terminal-rendering/pane-viewport-present'
import { getWindowVisibilityState } from '@/lib/window-activity/stale-document-visibility-state'

const VISIBLE_RESUME_FLUSH_CHARS = 256 * 1024
const WINDOW_WAKE_FLUSH_CHARS = 64 * 1024

export type TerminalHiddenReason = 'surface' | 'tab'

type ResumeTerminalVisibilityArgs = {
  manager: PaneManager
  isActive: boolean
  isChatViewMode: boolean
  chatViewChanged: boolean
  wasVisible: boolean
  shouldUseLightTabResume: boolean
  captureViewportPositions: (useRememberedSnapshots: boolean) => Map<number, ScrollState>
  withSuppressedScrollTracking: (callback: () => void) => void
}

type HideTerminalVisibilityArgs = {
  manager: PaneManager
  wasVisible: boolean
  wasWorktreeActive: boolean
  isWorktreeActive: boolean
  hasCompletedVisibleResume: boolean
  captureViewportPositions: (useRememberedSnapshots: boolean) => Map<number, ScrollState>
}

type HideTerminalVisibilityResult = {
  hiddenReason: TerminalHiddenReason | null
  renderingSuspended: boolean
}

type RecoverVisibleTerminalWindowWakeArgs = {
  manager: PaneManager
  resumeGeneration?: number
  phase: 'immediate' | 'settled'
}

function needsChatRevealRefresh(pane: ManagedPaneInternal): boolean {
  const { terminal } = pane
  // A temporary DOM fallback still needs the settled WebGL reattachment.
  if (
    !getActiveDomRenderer(terminal) ||
    pane.webglDisabledAfterContextLoss ||
    (pane.gpuRenderingEnabled && shouldUseTerminalWebgl(pane, { allowProbe: false }))
  ) {
    return true
  }
  const buffer = terminal.buffer.active
  return (
    buffer.viewportY !== buffer.baseY || getTerminalScrollIntentKind(terminal) !== 'followOutput'
  )
}

export function resumeTerminalVisibility({
  manager,
  isActive,
  isChatViewMode,
  chatViewChanged,
  wasVisible,
  shouldUseLightTabResume,
  captureViewportPositions,
  withSuppressedScrollTracking
}: ResumeTerminalVisibilityArgs): void {
  // Hiding clears the active link but leaves hover-cell cache; reset or a stationary pointer’s link stays dead until scroll.
  for (const pane of manager.getPanes()) {
    resetTerminalLinkifierHoverState(pane.terminal)
  }
  syncTerminalViewportIntents(manager)
  // Capture numeric viewport position before WebGL resume; text matching can jump among duplicate agent log lines.
  captureViewportPositions(!wasVisible)
  let repairedDpr = false
  withSuppressedScrollTracking(() => {
    if (shouldUseLightTabResume) {
      manager.resumeRendering('light')
      let cellMetricsChanged = false
      for (const pane of manager.getPanes()) {
        if (flushDeferredPaneMetricOptionsIfMeasurable(pane)) {
          cellMetricsChanged = true
        }
        // Light reveal otherwise has no renderer/fit repair for hidden-time DPR changes.
        if (repairPaneWebglCanvasDpr(pane) === 'repaired') {
          cellMetricsChanged = true
        }
      }
      auditPaneWeightParity(manager.getPanes(), useAppStore.getState().settings)
      // Keep drain/atlas rebuild off overlay-only switches to avoid fit races, but still recover bytes suppressed by hidden TUIs.
      requestLightTabBacklogRecovery(manager)
      if (cellMetricsChanged) {
        // Flushed metrics or a hidden-time DPR change altered cell size; light reveal must refit despite normally skipping fit.
        manager.fitAllRevealedPanes()
      }
      if (isActive && !isChatViewMode) {
        focusActivePane(manager)
      }
      // A chat toggle leaves these panes visible. A zero-distance scroll and a settled reveal each repaint every row.
      if (
        wasVisible &&
        chatViewChanged &&
        !cellMetricsChanged &&
        !manager.forEachInternalPane(needsChatRevealRefresh)
      ) {
        return
      }
    } else {
      // Flush after WebGL attachment to avoid a redundant suspended-DOM refresh while preserving first paint.
      repairedDpr = resumeTerminalVisibilityHeavy(manager, isActive && !isChatViewMode)
    }
    enforceTerminalViewportIntents(manager)
    if (!shouldUseLightTabResume) {
      auditPaneWeightParity(manager.getPanes(), useAppStore.getState().settings)
    }
    if (shouldUseLightTabResume) {
      // Preserve coherent DEC-2026 frames; settled refresh arms xterm’s watchdog without clearing shared GPU data.
      manager.scheduleRevealPresent()
    } else if (repairedDpr) {
      // DPR-stale atlas glyphs cannot wait two frames; rebuild before paint.
      resetAndRefreshAllTerminalWebglAtlases('visibility-resume-dpr')
      manager.scheduleRevealRepaint()
    } else {
      // Hidden parsing changes the model without presenting; force present now or unchanged-cell diff retains pre-hide pixels until settled rebuild.
      for (const pane of manager.getPanes()) {
        presentPaneViewport(pane)
      }
      // Settled present covers attach/measure races; the shared atlas is still valid (renderers rebuild their model on page-layout changes), so re-rasterizing every glyph is waste.
      manager.scheduleRevealPresent()
    }
  })
}

export function hideTerminalVisibility({
  manager,
  wasVisible,
  wasWorktreeActive,
  isWorktreeActive,
  hasCompletedVisibleResume,
  captureViewportPositions
}: HideTerminalVisibilityArgs): HideTerminalVisibilityResult {
  const surfaceBecameHidden = wasWorktreeActive && !isWorktreeActive
  if (wasVisible) {
    // Hidden DOM/layout churn can move viewport; retain the last visible position.
    captureViewportPositions(false)
  }
  if (!isWorktreeActive && (wasVisible || surfaceBecameHidden)) {
    // Never-shown tabs mounting in an inactive worktree dispose without shrinking the active workspace's warm-tab budget.
    if (!surfaceBecameHidden && !hasCompletedVisibleResume) {
      manager.suspendRendering({ mode: 'full', retain: false })
      return { hiddenReason: 'surface', renderingSuspended: true }
    }
    // xterm.write() keeps updating the hidden buffer; suspension only changes renderer lifetime.
    // Already-hidden tabs keep their existing LRU position on worktree leave instead of jumping ahead of the tab just left.
    manager.suspendRendering({ mode: 'full', preserveOrderIfRetained: !wasVisible })
    return { hiddenReason: 'surface', renderingSuspended: true }
  }
  if (!hasCompletedVisibleResume && wasVisible && wasWorktreeActive && isWorktreeActive) {
    // Initially hidden tabs must still suspend WebGL without shrinking the active workspace's warm-tab budget.
    manager.suspendRendering({ mode: 'full', retain: false })
    return { hiddenReason: 'tab', renderingSuspended: true }
  }
  if (wasVisible && isWorktreeActive) {
    const renderingSuspended = manager.suspendRendering('tab')
    return { hiddenReason: 'tab', renderingSuspended }
  }
  if (!isWorktreeActive) {
    return { hiddenReason: 'surface', renderingSuspended: false }
  }
  return { hiddenReason: null, renderingSuspended: false }
}

export function recoverVisibleTerminalWindowWake({
  manager,
  resumeGeneration,
  phase
}: RecoverVisibleTerminalWindowWakeArgs): void {
  // Display wake can leave visible xterm rendering stale without triggering hidden-state resume.
  syncTerminalViewportIntents(manager)
  for (const pane of manager.getPanes()) {
    // Undock/monitor moves can change DPR without box changes the addon detects; repair on wake/refocus too.
    repairPaneWebglCanvasDpr(pane, 'wake')
    requestTerminalBacklogRecovery(pane.terminal)
    flushTerminalOutput(pane.terminal, { maxChars: WINDOW_WAKE_FLUSH_CHARS })
    // Blur leaves stale hover-cell cache; reset on refocus unless a hovered link would flicker.
    if (!isTerminalLinkifierHoverActive(pane.terminal)) {
      resetTerminalLinkifierHoverState(pane.terminal)
    }
  }
  manager.resumeRendering()
  // Why: wake re-attaches WebGL — same transient cell-metric wobble guard as the heavy resume.
  manager.fitAllRevealedPanes()
  enforceTerminalViewportIntents(manager)
  if (resumeGeneration !== undefined) {
    // Every visible group fits its own panes, but the shared atlas sweep already covers all groups.
    const swept = getWindowVisibilityState().atlasSweepGeneration
    if (swept[phase] < resumeGeneration) {
      resetAndRefreshAllTerminalWebglAtlases('system-resume', { synchronous: true })
      swept[phase] = resumeGeneration
    }
  }
  manager.scheduleRevealPresent()
}

function requestLightTabBacklogRecovery(manager: PaneManager): void {
  for (const pane of manager.getPanes()) {
    requestTerminalBacklogRecovery(pane.terminal)
  }
}

function resumeTerminalVisibilityHeavy(manager: PaneManager, shouldFocus: boolean): boolean {
  // Drain only a bounded pre-fit backlog slice; keep ordering and continue asynchronously to avoid freezing app return.
  for (const pane of manager.getPanes()) {
    requestTerminalBacklogRecovery(pane.terminal)
    flushTerminalOutput(pane.terminal, { maxChars: VISIBLE_RESUME_FLUSH_CHARS })
  }
  // Intent was latched by the caller before queued writes can expose transient geometry.
  // Resume WebGL before first paint to avoid stretched DOM fallback, despite slower Windows context creation.
  manager.resumeRendering()
  // Unchanged grid can still have stale backing-store DPR; repair before final shared-atlas presentation.
  let repairedDpr = false
  for (const pane of manager.getPanes()) {
    if (repairPaneWebglCanvasDpr(pane) === 'repaired') {
      repairedDpr = true
    }
  }
  // Guard post-WebGL fit against transient DOM/WebGL one-column mismatch that reflows and garbles inline TUIs.
  manager.fitAllRevealedPanes()
  if (shouldFocus) {
    focusActivePane(manager)
  }
  return repairedDpr
}

function enforceTerminalViewportIntents(manager: PaneManager): void {
  for (const pane of manager.getPanes()) {
    enforceTerminalCurrentScrollIntent(pane.terminal)
  }
}

function syncTerminalViewportIntents(manager: PaneManager): void {
  for (const pane of manager.getPanes()) {
    // Capture content-stable pinned viewport after native trimming but before resume/fit can disturb it.
    syncTerminalScrollIntentFromViewport(pane.terminal)
  }
}
