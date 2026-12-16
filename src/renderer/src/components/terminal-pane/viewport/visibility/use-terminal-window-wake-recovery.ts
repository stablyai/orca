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
      source: 'focus' | 'visibilitychange' | 'system-resumed',
      resumeGeneration?: number
    ): void => {
      const manager = managerRef.current
      if (!manager || (pendingWake && resumeGeneration === undefined)) {
        return
      }
      // A verified wake supersedes a light pass even when Chromium withholds the settled frame.
      cancelScheduledWakeRecovery()
      const kind = `wake-recovery:${source}`
      let immediateMs = 0
      const reportWake = (settledMs: number | null): void => {
        recordTerminalFreezeBreadcrumb(kind, {
          source,
          immediateMs,
          settledMs,
          clearGlyphAtlases: resumeGeneration !== undefined
        })
      }
      measureWakeRecovery(
        () => {
          recoverVisibleTerminalWindowWake({ manager, resumeGeneration, phase: 'immediate' })
          if (resumeGeneration !== undefined) {
            lastHandledResumeGeneration = resumeGeneration
          }
          if (typeof requestAnimationFrame !== 'function') {
            reassertPanePtySizes()
            return
          }
          const frameId = requestAnimationFrame(() => {
            if (pendingWake?.frameId !== frameId) {
              return
            }
            pendingWake = null
            const settledManager = managerRef.current
            if (!settledManager || !isVisibleRef.current || !isEffectivelyWindowVisible()) {
              reportWake(null)
              return
            }
            measureWakeRecovery(() => {
              recoverVisibleTerminalWindowWake({
                manager: settledManager,
                resumeGeneration,
                phase: 'settled'
              })
              reassertPanePtySizes()
            }, reportWake)
          })
          pendingWake = { frameId, reportCancelled: () => reportWake(null) }
        },
        (durationMs) => {
          immediateMs = durationMs
          if (pendingWake === null) {
            reportWake(null)
          }
        }
      )
    }
    // Frequent refocus atlas clears race xterm page merging; retry WebGL/refit with pane-scoped repaint instead.
    const onFocus = (): void => {
      if (isEffectivelyWindowVisible()) {
        recoverVisibleWake('focus')
      }
    }
    const onVisibilityChange = (): void => {
      if (!isEffectivelyWindowVisible()) {
        cancelScheduledWakeRecovery()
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
        cancelScheduledWakeRecovery()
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
    }
  }, [isVisible, isVisibleRef, managerRef, panePtyBindingsRef])
}
