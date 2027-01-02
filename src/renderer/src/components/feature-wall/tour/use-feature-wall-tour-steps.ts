import { useMemo, useState } from 'react'

type TourStep = { id: string }

/** The steps inside one workflow of the tour, and which of them is open. */
export function useFeatureWallTourSteps<Step extends TourStep>(
  getSteps: () => readonly Step[],
  fallbackId: Step['id']
) {
  const steps = useMemo(() => getSteps(), [getSteps])
  const firstId: Step['id'] = steps[0]?.id ?? fallbackId
  const [stepId, setStepId] = useState<Step['id']>(firstId)
  return { steps, firstId, stepId, setStepId }
}

/** The open step, or the first one when the id names none. */
export function activeTourStep<Step extends TourStep>(
  steps: readonly Step[],
  stepId: Step['id']
): Step | null {
  return steps.find((step) => step.id === stepId) ?? steps[0] ?? null
}

/** The step Continue opens; undefined after the last. An id that names no step leads to the first. */
export function nextTourStep<Step extends TourStep>(
  steps: readonly Step[],
  stepId: Step['id']
): Step | undefined {
  return steps[steps.findIndex((step) => step.id === stepId) + 1]
}
