import { useEffect, type RefObject } from 'react'
import type { ContextualTourId } from '#shared/feature-education/contextual-tours/contextual-tours'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  hasContextualTourTargetMoved,
  type MeasuredContextualTourTarget
} from './contextual-tour-overlay-measurement'

/** Measures an active tour again when its target may have moved or its steps may have changed. */
export function useContextualTourMeasureTriggers(
  activeTourId: ContextualTourId | null,
  measuredTargetRef: RefObject<MeasuredContextualTourTarget | null>,
  measureTourOverlay: () => void
): void {
  useEffect(() => {
    if (!activeTourId) {
      return
    }
    // Coalesce triggers per frame; scroll probes only the target rect, while 500ms scans detect appearing/disappearing steps.
    let frame: number | null = null
    let fullPassQueued = false
    const scheduleMeasure = (fullPass: boolean): void => {
      fullPassQueued = fullPassQueued || fullPass
      if (frame !== null) {
        return
      }
      frame = window.requestAnimationFrame(() => {
        frame = null
        const runFullPass = fullPassQueued
        fullPassQueued = false
        if (runFullPass || hasContextualTourTargetMoved(measuredTargetRef.current)) {
          measureTourOverlay()
        }
      })
    }
    const scheduleTargetMeasure = (): void => scheduleMeasure(false)
    const scheduleFullMeasure = (): void => scheduleMeasure(true)
    window.addEventListener('resize', scheduleFullMeasure)
    window.addEventListener('scroll', scheduleTargetMeasure, true)
    // Hidden windows cannot run queued rAF; resume full measurement when visible instead of polling idle.
    const stopFullPassInterval = installWindowVisibilityInterval({
      run: scheduleFullMeasure,
      intervalMs: 500
    })
    return () => {
      if (frame !== null) {
        window.cancelAnimationFrame(frame)
      }
      window.removeEventListener('resize', scheduleFullMeasure)
      window.removeEventListener('scroll', scheduleTargetMeasure, true)
      stopFullPassInterval()
    }
  }, [activeTourId, measuredTargetRef, measureTourOverlay])
}
