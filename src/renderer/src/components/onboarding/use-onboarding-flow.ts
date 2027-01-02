import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { OnboardingState } from '#shared/onboarding/onboarding-state-types'
import { remapOpenOnboardingLastCompletedStep } from './onboarding-flow-state'
import { useOnboardingSettingsGate } from './onboarding-settings-hydration'
import { selectOnboardingWorkspaceId } from './onboarding-workspace-selection'
import { useInitialAgentPick } from './use-initial-agent-pick'
import { useOnboardingAgentChoice } from './use-onboarding-agent-choice'
import { useOnboardingFlowActions } from './use-onboarding-flow-actions'
import { useOnboardingFlowTelemetry } from './use-onboarding-flow-telemetry'
import { useOnboardingIntegrationsAutoAdvance } from './use-onboarding-integrations-auto-advance'
import { useOnboardingSteps } from './use-onboarding-steps'
import { useOnboardingThemeChoice } from './use-onboarding-theme-preview'

export function useOnboardingFlow(
  onboarding: OnboardingState,
  onOnboardingChange: (state: OnboardingState) => void
) {
  const settings = useAppStoreKey('settings')
  const { waitingForSettings, canNavigate } = useOnboardingSettingsGate(settings)
  const selectedWorkspaceId = useAppStore(selectOnboardingWorkspaceId)
  const needsProject = selectedWorkspaceId === null && settings?.experimentalUnifiedSidebar !== true
  const lastCompletedStep = remapOpenOnboardingLastCompletedStep(onboarding)
  const agentStepCompleted = lastCompletedStep >= 1

  const steps = useOnboardingSteps(lastCompletedStep, canNavigate)
  const agent = useOnboardingAgentChoice(settings, agentStepCompleted)
  const theme = useOnboardingThemeChoice(settings, steps.currentStep.id)

  const refreshPreflightStatus = appStoreActions.refreshPreflightStatus
  useEffect(() => {
    void refreshPreflightStatus()
  }, [refreshPreflightStatus])
  useOnboardingIntegrationsAutoAdvance({
    canNavigate,
    waitingForSettings,
    steps,
    onOnboardingChange
  })
  const telemetry = useOnboardingFlowTelemetry({
    settings,
    remappedLastCompletedStep: lastCompletedStep,
    currentStep: steps.currentStep,
    waitingForSettings
  })
  useInitialAgentPick({ agentStepCompleted, settings, agent })

  const actions = useOnboardingFlowActions({
    settings,
    canNavigate,
    selectedWorkspaceId,
    needsProject,
    steps,
    agent,
    theme,
    telemetry,
    onboardingChecklist: onboarding.checklist,
    onOnboardingChange
  })

  return {
    settings,
    updateSettings: appStoreActions.updateSettings,
    waitingForSettings,
    canNavigate,
    needsProject,
    steps,
    agent,
    theme,
    setLifecycleRootRef: theme.setLifecycleRootRef,
    ...actions
  }
}
