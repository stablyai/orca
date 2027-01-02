import { useMemo, useState } from 'react'
import {
  getFeatureWallSetupSteps,
  getFirstIncompleteFeatureWallSetupStepId
} from '#shared/feature-education/explore/feature-wall-setup-steps'
import type { FeatureWallSetupStepId } from '#shared/feature-education/explore/feature-wall-setup-steps'
import { FeatureWallSetupChecklist } from '../../feature-wall/setup/FeatureWallSetupChecklist'
import { useSetupGuideProgress } from '../../setup-guide/use-setup-guide-progress'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import type { PreflightCardStatuses } from '@/components/integrations/source-control/source-control-preflight-card-status'

export function SettingsSetupGuidePane({
  hostScope,
  pickedPreflight
}: {
  hostScope?: SettingsHostScope
  pickedPreflight?: PreflightCardStatuses
}): React.JSX.Element {
  const setupSteps = useMemo(() => getFeatureWallSetupSteps(), [])
  const [orchestrationSkillInstalled, setOrchestrationSkillInstalled] = useState(false)
  const [browserUseSkillInstalled, setBrowserUseSkillInstalled] = useState(false)
  const progress = useSetupGuideProgress(
    true,
    orchestrationSkillInstalled,
    browserUseSkillInstalled,
    pickedPreflight
  )
  const [userSelectedStepId, setUserSelectedStepId] = useState<FeatureWallSetupStepId | null>(null)
  // Follow the first unfinished step until the user picks one.
  const activeStepId =
    userSelectedStepId ?? getFirstIncompleteFeatureWallSetupStepId(progress.stepDone)
  const activeStep = setupSteps.find((step) => step.id === activeStepId) ?? setupSteps[0] ?? null

  const handleSelectStep = (id: FeatureWallSetupStepId): void => {
    setUserSelectedStepId(id)
  }

  return (
    <div className="h-[min(740px,calc(100vh-14rem))] min-h-[540px] @container/guide">
      <FeatureWallSetupChecklist
        layout="embedded"
        hostScope={hostScope}
        pickedPreflight={pickedPreflight}
        activeStep={activeStep}
        progress={progress}
        onSelectStep={handleSelectStep}
        onOrchestrationSkillInstalledChange={setOrchestrationSkillInstalled}
        onBrowserUseSkillInstalledChange={setBrowserUseSkillInstalled}
      />
    </div>
  )
}
