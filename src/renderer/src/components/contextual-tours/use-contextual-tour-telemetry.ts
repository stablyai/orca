import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { ContextualTourId } from '#shared/feature-education/contextual-tours/contextual-tours'
import type { ContextualTourOutcome } from '#shared/feature-education/feature-education-telemetry'
import {
  trackContextualTourOutcome,
  trackContextualTourShown
} from '@/diagnostics/telemetry/feature-education-telemetry'
import { getContextualTourCleanupOutcome } from './contextual-tour-overlay-measurement'

/** What one run of a tour reports. */
type ContextualTourRun = {
  /** Set once the tour was on screen; a tour nobody saw reports no outcome. */
  shownTourId: ContextualTourId | null
  outcomeSent: boolean
  stepsSeen: Set<number>
  totalSteps: number
  furthestStepIndex: number
  definedStepCount: number
}

export function newContextualTourRun(definedStepCount: number): ContextualTourRun {
  return {
    shownTourId: null,
    outcomeSent: false,
    stepsSeen: new Set(),
    totalSteps: 1,
    furthestStepIndex: 0,
    definedStepCount
  }
}

/** The run being recorded, and a function that reports how it ended, at most once. */
export function useContextualTourRun(
  activeTourId: ContextualTourId | null,
  activeTourSource: string | null
): {
  runRef: RefObject<ContextualTourRun>
  emitOutcome: (outcome: ContextualTourOutcome) => void
} {
  const runRef = useRef<ContextualTourRun>(newContextualTourRun(1))
  const emitOutcome = useCallback(
    (outcome: ContextualTourOutcome): void => {
      const run = runRef.current
      if (!activeTourId || run.outcomeSent || run.shownTourId !== activeTourId) {
        return
      }
      run.outcomeSent = true
      const { furthestStepIndex, definedStepCount } = run
      trackContextualTourOutcome({
        tourId: activeTourId,
        source: activeTourSource,
        outcome,
        stepsSeen: run.stepsSeen.size,
        totalSteps: run.totalSteps,
        ...(furthestStepIndex > 0 ? { furthestStepIndex, definedStepCount } : {})
      })
    },
    [activeTourId, activeTourSource]
  )
  return { runRef, emitOutcome }
}

function recordStepSeen(run: ContextualTourRun, stepIndex: number): void {
  run.stepsSeen.add(stepIndex)
  run.furthestStepIndex = Math.max(run.furthestStepIndex, stepIndex + 1)
}

/** Reports the tour as shown once, records each step on screen, and reports an outcome when the tour goes away. */
export function useContextualTourExposure({
  runRef,
  emitOutcome,
  activeTourId,
  activeTourSource,
  activeStepIndex,
  renderState,
  wasFeaturePreviouslyInteracted
}: {
  runRef: RefObject<ContextualTourRun>
  emitOutcome: (outcome: ContextualTourOutcome) => void
  activeTourId: ContextualTourId | null
  activeTourSource: string | null
  activeStepIndex: number
  /** What is on screen now; null while nothing is. */
  renderState: object | null
  wasFeaturePreviouslyInteracted: boolean
}): void {
  useEffect(() => {
    if (!activeTourId || !renderState) {
      return
    }
    const run = runRef.current
    const firstShown = run.shownTourId !== activeTourId
    run.shownTourId = activeTourId
    recordStepSeen(run, activeStepIndex)
    if (firstShown) {
      trackContextualTourShown({
        tourId: activeTourId,
        source: activeTourSource,
        wasFeaturePreviouslyInteracted
      })
    }
  }, [
    activeStepIndex,
    activeTourId,
    activeTourSource,
    renderState,
    runRef,
    wasFeaturePreviouslyInteracted
  ])

  useEffect(() => {
    if (!activeTourId) {
      return
    }

    const emitPendingCancellation = (): void => {
      emitOutcome(getContextualTourCleanupOutcome(activeTourId))
    }

    window.addEventListener('beforeunload', emitPendingCancellation)
    return () => {
      window.removeEventListener('beforeunload', emitPendingCancellation)
      // Record an outcome for shown tours even if the renderer exits before Skip/Done.
      emitPendingCancellation()
    }
  }, [activeTourId, emitOutcome])
}
