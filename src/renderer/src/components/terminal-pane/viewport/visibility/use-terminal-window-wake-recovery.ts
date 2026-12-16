import { useEffect } from 'react'
import { getWindowVisibilityState } from './stale-document-visibility-state'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { recoverVisibleTerminalWindowWake } from './terminal-visibility-resume'
import { repairPaneWebglCanvasDpr } from '@/lib/pane-manager/terminal-rendering/terminal-canvas-dpr-repair'
import { requestStablePaneFit } from '@/lib/pane-manager/terminal-fit/pane-fit-resize-observer'
import { recordTerminalFreezeBreadcrumb } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'
import type { IDisposable } from '@xterm/xterm'
import { watchDevicePixelRatio } from '@/lib/device-pixel-ratio-watch'
import { paneIsCoveredByNativeChat } from '../../chat/native-chat-covered-pane'
import {
  isDocumentVisibilityProvenStale,
  isWindowNativelyHidden,
  registerStaleDocumentVisibilityRecovery
} from './stale-document-visibility'

type UseTerminalWindowWakeRecoveryArgs = {
  isVisible: boolean
  managerRef: React.RefObject<PaneManager | null>
  isVisibleRef: React.RefObject<boolean>
  panePtyBindingsRef?: React.RefObject<Map<number, IDisposable>>
}

type WindowWakePtyBinding = IDisposable & {
  reassertPtySizeAfterWindowWake?: () => void
}

const DPR_RECOVERY_RETRY_FRAMES = 16
const WAKE_SETTLE_FALLBACK_MS = 100

function measureWakeRecovery(recover: () => void, onMeasured: (durationMs: number) => void): void {
  const startedAt = performance.now()
  try {
    recover()
  } finally {
    onMeasured(performance.now() - startedAt)
  }
}

// Chromium can withhold animation frames even after native visibility is confirmed.
function scheduleWakeSettlement(finish: (cancelled: boolean) => void): () => void {
  let pending = true
  const complete = (cancelled: boolean): void => {
    if (!pending) {
      return
    }
    pending = false
    clearTimeout(timer)
    if (frameId !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(frameId)
    }
    finish(cancelled)
  }
  const settle = (): void => complete(false)
  const frameId =
    typeof requestAnimationFrame === 'function' ? requestAnimationFrame(settle) : undefined
  const timer = setTimeout(settle, frameId === undefined ? 0 : WAKE_SETTLE_FALLBACK_MS)
  return () => complete(true)
}

export function useTerminalWindowWakeRecovery({
  isVisible,
  managerRef,
  isVisibleRef,
  panePtyBindingsRef
}: UseTerminalWindowWakeRecoveryArgs): void {
  useEffect(() => {
    if (!isVisible) {
      return
    }
    let effectDisposed = false
    let cancelPendingWake: (() => void) | null = null
    let lastHandledResumeGeneration = -1
    let dprRecoveryFrameId: number | null = null
    let dprRecoveryFramesRemaining = 0
    let observedDevicePixelRatio = window.devicePixelRatio
    let fittedDevicePixelRatio = observedDevicePixelRatio
    const isEffectivelyWindowVisible = (): boolean =>
      !isWindowNativelyHidden() &&
      (typeof document === 'undefined' ||
        document.visibilityState !== 'hidden' ||
        isDocumentVisibilityProvenStale())
    const cancelScheduledDprRecovery = (): void => {
      if (dprRecoveryFrameId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dprRecoveryFrameId)
      }
      dprRecoveryFrameId = null
      dprRecoveryFramesRemaining = 0
    }
    const reassertPanePtySizes = (): void => {
      for (const binding of panePtyBindingsRef?.current.values() ?? []) {
        // Why: one settled read avoids duplicate SSH RPCs while still detecting a dropped resize.
        const windowWakeBinding = binding as WindowWakePtyBinding
        windowWakeBinding.reassertPtySizeAfterWindowWake?.()
      }
    }
    const recoverVisibleWake = (
      source: 'focus' | 'visibilitychange' | 'system-resumed',
      resumeGeneration?: number
    ): void => {
      const manager = managerRef.current
      if (!manager || (cancelPendingWake && resumeGeneration === undefined)) {
        return
      }
      // A verified wake supersedes a light pass even when Chromium withholds the settled frame.
      cancelPendingWake?.()
      const startedAt = performance.now()
      recoverVisibleTerminalWindowWake({ manager, resumeGeneration, phase: 'immediate' })
      if (resumeGeneration !== undefined) {
        lastHandledResumeGeneration = resumeGeneration
      }
      const immediateMs = performance.now() - startedAt
      const reportWake = (settledMs: number | null): void => {
        recordTerminalFreezeBreadcrumb(`wake-recovery:${source}`, {
          source,
          immediateMs,
          settledMs,
          clearGlyphAtlases: resumeGeneration !== undefined
        })
      }
      cancelPendingWake = scheduleWakeSettlement((cancelled) => {
        cancelPendingWake = null
        if (
          cancelled ||
          managerRef.current !== manager ||
          !isVisibleRef.current ||
          !isEffectivelyWindowVisible() ||
          (resumeGeneration !== undefined &&
            resumeGeneration !== getWindowVisibilityState().resumeGeneration)
        ) {
          reportWake(null)
          return
        }
        measureWakeRecovery(() => {
          recoverVisibleTerminalWindowWake({ manager, resumeGeneration, phase: 'settled' })
          reassertPanePtySizes()
        }, reportWake)
      })
    }
    // Frequent refocus atlas clears race xterm page merging; retry WebGL/refit with pane-scoped repaint instead.
    const onFocus = (): void => {
      if (isEffectivelyWindowVisible()) {
        recoverVisibleWake('focus')
      }
    }
    const onVisibilityChange = (): void => {
      if (!isEffectivelyWindowVisible()) {
        cancelPendingWake?.()
        return
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        recoverVisibleWake('visibilitychange')
      }
    }
    // Single shared wake/native-shown/stale-visibility stream deduplicates OS resume (visible or stale hidden) by generation.
    const unregisterStaleVisibilityRecovery = registerStaleDocumentVisibilityRecovery((event) => {
      if (effectDisposed) {
        return
      }
      if (event?.visible === false || isWindowNativelyHidden()) {
        cancelPendingWake?.()
        return
      }
      if (!isVisibleRef.current) {
        return
      }
      if (event?.reason === 'native-window-wake') {
        const resumeGen = event.resumeGeneration ?? 0
        if (resumeGen <= lastHandledResumeGeneration) {
          if (event.transitionedVisible) {
            recoverVisibleWake('visibilitychange')
          }
          return
        }
        recoverVisibleWake('system-resumed', resumeGen)
      } else if (event?.reason === 'user-input' || event?.reason === 'native-window-shown') {
        recoverVisibleWake('visibilitychange')
      }
    })
    const repairVisiblePanesForDpr = (devicePixelRatio: number): boolean => {
      const manager = managerRef.current
      if (!manager || !isVisibleRef.current) {
        return false
      }
      let deferred = false
      let repaired = false
      for (const pane of manager.getPanes?.() ?? []) {
        if (paneIsCoveredByNativeChat(pane)) {
          continue
        }
        const state = repairPaneWebglCanvasDpr(pane, 'wake')
        deferred = deferred || state === 'deferred'
        repaired = repaired || state === 'repaired'
      }
      if (repaired || devicePixelRatio !== fittedDevicePixelRatio) {
        // DPR changes cells without a box change (no ResizeObserver fit); one stable fit per DPR coalesces with zoom's observer fit.
        fittedDevicePixelRatio = devicePixelRatio
        manager.forEachInternalPane((pane) => requestStablePaneFit(pane))
      }
      if (!deferred) {
        observedDevicePixelRatio = devicePixelRatio
      }
      return !deferred
    }
    const scheduleDprRecovery = (): void => {
      if (dprRecoveryFrameId !== null || typeof requestAnimationFrame !== 'function') {
        return
      }
      dprRecoveryFramesRemaining = DPR_RECOVERY_RETRY_FRAMES
      const retry = (): void => {
        dprRecoveryFrameId = null
        if (repairVisiblePanesForDpr(window.devicePixelRatio)) {
          dprRecoveryFramesRemaining = 0
          return
        }
        dprRecoveryFramesRemaining -= 1
        if (dprRecoveryFramesRemaining > 0) {
          dprRecoveryFrameId = requestAnimationFrame(retry)
        }
      }
      dprRecoveryFrameId = requestAnimationFrame(retry)
    }
    const onDevicePixelRatioSignal = (): void => {
      // xterm’s own DPR observer can miss changes while hidden.
      const devicePixelRatio = window.devicePixelRatio
      if (devicePixelRatio === observedDevicePixelRatio) {
        return
      }
      if (dprRecoveryFrameId !== null) {
        return
      }
      if (!repairVisiblePanesForDpr(devicePixelRatio)) {
        scheduleDprRecovery()
      }
    }
    const stopWatchingDevicePixelRatio = watchDevicePixelRatio(onDevicePixelRatioSignal)
    window.addEventListener('focus', onFocus)
    window.addEventListener('resize', onDevicePixelRatioSignal)
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    return () => {
      effectDisposed = true
      cancelPendingWake?.()
      cancelScheduledDprRecovery()
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('resize', onDevicePixelRatioSignal)
      stopWatchingDevicePixelRatio()
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      unregisterStaleVisibilityRecovery()
    }
  }, [isVisible, isVisibleRef, managerRef, panePtyBindingsRef])
}
