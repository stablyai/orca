import { useMemo } from 'react'
import {
  FEATURE_WALL_SETUP_STEPS,
  getFirstIncompleteFeatureWallSetupStepId,
  type FeatureWallSetupStepId
} from '#shared/feature-education/explore/feature-wall-setup-steps'
import { useSetupGuideProgress } from '../../setup-guide/use-setup-guide-progress'
import type { PreflightCardStatuses } from '@/components/integrations/source-control/source-control-preflight-card-status'

export type SettingsSetupGuideProgress = {
  ready: boolean
  doneCount: number
  total: number
  firstIncompleteStepId: FeatureWallSetupStepId | null
}

function getSettingsSetupGuideProgress(progress: {
  ready: boolean
  stepDone: Partial<Record<FeatureWallSetupStepId, boolean>>
}): SettingsSetupGuideProgress {
  const doneCount = FEATURE_WALL_SETUP_STEPS.filter((step) => progress.stepDone[step.id]).length
  const firstIncompleteStepId =
    doneCount === FEATURE_WALL_SETUP_STEPS.length
      ? null
      : getFirstIncompleteFeatureWallSetupStepId(progress.stepDone)

  return {
    ready: progress.ready,
    doneCount,
    total: FEATURE_WALL_SETUP_STEPS.length,
    firstIncompleteStepId
  }
}

export function useSettingsSetupGuideProgress(
  pickedPreflight: PreflightCardStatuses | undefined
): SettingsSetupGuideProgress {
  const fullProgress = useSetupGuideProgress(true, false, false, pickedPreflight)

  return useMemo(() => getSettingsSetupGuideProgress(fullProgress), [fullProgress])
}
