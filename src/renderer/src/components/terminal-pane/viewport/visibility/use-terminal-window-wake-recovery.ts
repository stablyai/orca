import { useEffect } from 'react'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { recoverVisibleTerminalWindowWake } from './terminal-visibility-resume'
import { repairPaneWebglCanvasDpr } from '@/lib/pane-manager/terminal-rendering/terminal-canvas-dpr-repair'
import { presentPaneViewport } from '@/lib/pane-manager/terminal-rendering/pane-viewport-present'
import { requestStablePaneFit } from '@/lib/pane-manager/terminal-fit/pane-fit-resize-observer'
import { recordTerminalFreezeBreadcrumb } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'
import type { IDisposable } from '@xterm/xterm'
import { watchDevicePixelRatio } from '@/lib/device-pixel-ratio-watch'
import {
  isDocumentVisibilityProvenStale,
  markDocumentVisibilityProvenStale,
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

function measureWakeRecovery(recover: () => void, onMeasured: (durationMs: number) => void): void {
  const startedAt = performance.now()
  try {
    recover()
  } finally {
    onMeasured(performance.now() - startedAt)
  }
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
    let pendingWake: { frameId: number; reportCancelled: () => void } | null = null
    let dprRecoveryFrameId: number | null = null
    let dprRecoveryFramesRemaining = 0
    let settledClearGlyphAtlases = false
    let observedDevicePixelRatio = window.devicePixelRatio
    let fittedDevicePixelRatio = observedDevicePixelRatio
    const cancelScheduledWakeRecovery = (): void => {
      const wake = pendingWake
      if (!wake) {
        return
      }
      pendingWake = null
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(wake.frameId)
      }
      wake.reportCancelled()
    }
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
      clearGlyphAtlases: boolean,
      source: 'focus' | 'visibilitychange' | 'system-resumed'
    ): void => {
      // Focus and visibility often fire together; keep one immediate recovery and one settled RAF pass.
      if (pendingWake !== null) {
        // A coalesced settled pass may only strengthen: later focus must not cancel a genuine wake’s atlas clear.
        settledClearGlyphAtlases = settledClearGlyphAtlases || clearGlyphAtlases
        return
      }
      const manager = managerRef.current
      if (!manager) {
        return
      }
      const kind = `wake-recovery:${source}`
      let immediateMs = 0
      const reportWake = (settledMs: number | null, clearedGlyphAtlases: boolean): void => {
        recordTerminalFreezeBreadcrumb(kind, {
          source,
          immediateMs,
          settledMs,
          clearGlyphAtlases: clearedGlyphAtlases
        })
      }
      measureWakeRecovery(
        () => {
          recoverVisibleTerminalWindowWake({
            manager,
            clearGlyphAtlases
          })
          if (typeof requestAnimationFrame !== 'function') {
            reassertPanePtySizes()
            return
          }
          settledClearGlyphAtlases = clearGlyphAtlases
          const frameId = requestAnimationFrame(() => {
            if (pendingWake?.frameId !== frameId) {
              return
            }
            pendingWake = null
            const clearGlyphAtlasesOnSettle = settledClearGlyphAtlases
            settledClearGlyphAtlases = false
            const settledManager = managerRef.current
            if (!settledManager || !isVisibleRef.current) {
              reportWake(null, clearGlyphAtlases)
              return
            }
            measureWakeRecovery(
              () => {
                recoverVisibleTerminalWindowWake({
                  manager: settledManager,
                  clearGlyphAtlases: clearGlyphAtlasesOnSettle
                })
                reassertPanePtySizes()
              },
              (settledMs) => reportWake(settledMs, clearGlyphAtlasesOnSettle)
            )
          })
          pendingWake = { frameId, reportCancelled: () => reportWake(null, clearGlyphAtlases) }
        },
        (durationMs) => {
          immediateMs = durationMs
          if (pendingWake === null) {
            reportWake(null, clearGlyphAtlases)
          }
        }
      )
    }
    // Frequent refocus atlas clears race xterm page merging; retry WebGL/refit with pane-scoped repaint instead.
    const onFocus = (): void => recoverVisibleWake(false, 'focus')
    const onVisibilityChange = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        recoverVisibleWake(false, 'visibilitychange')
      }
    }
    // Why: Linux has no window-occlusion tracking, so visibilitychange never
    // fires around system suspend; the main process broadcasts OS resume.
    // On macOS, Chromium can also remain stale 'hidden' after wake on an unfocused display; verify native shown state and share stale-visibility recovery.
    const onSystemResumed = (): void => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        recoverVisibleWake(true, 'system-resumed')
        return
      }
      const isWindowShown = window.api?.ui?.isWindowShown
      if (typeof isWindowShown !== 'function') {
        if (isDocumentVisibilityProvenStale()) {
          recoverVisibleWake(true, 'system-resumed')
        }
        return
      }
      void isWindowShown()
        .then((shown) => {
          if (effectDisposed || !shown || !isVisibleRef.current) {
            return
          }
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            if (!markDocumentVisibilityProvenStale('native-window-wake')) {
              recoverVisibleWake(true, 'system-resumed')
            }
            return
          }
          recoverVisibleWake(true, 'system-resumed')
        })
        .catch(() => {})
    }
    const unregisterStaleVisibilityRecovery = registerStaleDocumentVisibilityRecovery((event) => {
      if (effectDisposed || !isVisibleRef.current || !isDocumentVisibilityProvenStale()) {
        return
      }
      if (event?.reason === 'native-window-wake') {
        recoverVisibleWake(true, 'system-resumed')
      } else {
        recoverVisibleWake(false, 'visibilitychange')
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
        const state = repairPaneWebglCanvasDpr(pane)
        deferred = deferred || state === 'deferred'
        if (state === 'repaired') {
          repaired = true
          presentPaneViewport(pane)
        }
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
    // Focus-preserving wake emits no focus/visibility event; main’s resume IPC requests full atlas recovery.
    const unsubscribeSystemResumed =
      typeof window.api?.ui?.onSystemResumed === 'function'
        ? window.api.ui.onSystemResumed(onSystemResumed)
        : null
    return () => {
      effectDisposed = true
      cancelScheduledWakeRecovery()
      cancelScheduledDprRecovery()
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('resize', onDevicePixelRatioSignal)
      stopWatchingDevicePixelRatio()
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      unregisterStaleVisibilityRecovery()
      unsubscribeSystemResumed?.()
    }
  }, [isVisible, isVisibleRef, managerRef, panePtyBindingsRef])
}
