import { useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'
import { persistStep } from './use-onboarding-flow-persistence'
import { STEPS } from './use-onboarding-flow-types'

type OnboardingIntegrationsAutoAdvance = {
  canNavigate: () => boolean
  waitingForSettings: boolean
  currentStep: (typeof STEPS)[number]
  getNextStepIndex: (index: number) => number
  onOnboardingChange: (state: OnboardingState) => void
  preflightStatusChecked: boolean
  skipIntegrations: boolean
  stepIndex: number
  setStepIndex: (index: number) => void
}

export function useOnboardingIntegrationsAutoAdvance({
  canNavigate,
  waitingForSettings,
  currentStep,
  getNextStepIndex,
  onOnboardingChange,
  preflightStatusChecked,
  skipIntegrations,
  stepIndex,
  setStepIndex
}: OnboardingIntegrationsAutoAdvance): void {
  useEffect(() => {
    if (
      waitingForSettings ||
      !canNavigate() ||
      currentStep.id !== 'integrations' ||
      !preflightStatusChecked ||
      !skipIntegrations
    ) {
      return
    }
    const nextIndex = getNextStepIndex(stepIndex)
    setStepIndex(nextIndex)
    // Why: persistence must resume at the next visible step, not bounce back through skipped optional pages.
    const skippedThroughStepNumber = Math.max(
      currentStep.stepNumber,
      STEPS[nextIndex].stepNumber - 1
    )
    void persistStep(skippedThroughStepNumber).then(onOnboardingChange, (err) => {
      toast.error(
        translate(
          'auto.components.onboarding.use.onboarding.flow.52acfbef51',
          'Could not save progress'
        ),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
    })
  }, [
    canNavigate,
    currentStep.id,
    currentStep.stepNumber,
    getNextStepIndex,
    onOnboardingChange,
    preflightStatusChecked,
    skipIntegrations,
    setStepIndex,
    stepIndex,
    waitingForSettings
  ])
}
