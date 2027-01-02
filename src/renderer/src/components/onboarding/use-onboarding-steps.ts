import { useCallback, useMemo, useState } from 'react'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isSkippedStepIndex,
  resolveStepIndex,
  shouldSkipIntegrationsStep,
  shouldSkipWindowsTerminalStep
} from './onboarding-flow-state'
import { STEPS, stepIndexAfterCompletedStep } from './use-onboarding-flow-types'

export type OnboardingSteps = ReturnType<typeof useOnboardingSteps>

/** Which page is open, which pages this computer skips, and moving between the rest. */
export function useOnboardingSteps(lastCompletedStep: number, canNavigate: () => boolean) {
  const preflightStatus = useAppStoreKey('preflightStatus')
  // Why: renderToStaticMarkup uses Zustand's initial snapshot; the sync read keeps tests and the first client render aligned.
  const effectivePreflightStatus = preflightStatus ?? useAppStore.getState().preflightStatus
  const skipIntegrations = shouldSkipIntegrationsStep(effectivePreflightStatus)
  const skipWindowsTerminal = shouldSkipWindowsTerminalStep(isWindowsUserAgent())
  const skipOptions = useMemo(
    () => ({ skipIntegrations, skipWindowsTerminal }),
    [skipIntegrations, skipWindowsTerminal]
  )
  const [stepIndex, setStepIndex] = useState(() =>
    resolveStepIndex(stepIndexAfterCompletedStep(lastCompletedStep), skipOptions, 'forward')
  )

  // Omit skipped steps so the stepper shows only reachable pages.
  const progressSteps = useMemo(
    () =>
      STEPS.map((step, index) => ({ step, index })).filter(
        ({ index }) => !isSkippedStepIndex(index, skipOptions)
      ),
    [skipOptions]
  )
  // Resolve skipped resume targets forward before calculating visible progress.
  const displayedStepIndex = resolveStepIndex(stepIndex, skipOptions, 'forward')
  const progressStepIndex = Math.max(
    0,
    progressSteps.findIndex(({ index }) => index === displayedStepIndex)
  )

  const getNextStepIndex = useCallback(
    (index: number): number => resolveStepIndex(index + 1, skipOptions, 'forward'),
    [skipOptions]
  )
  const back = useCallback(() => {
    if (canNavigate()) {
      setStepIndex((index) => resolveStepIndex(index - 1, skipOptions, 'backward'))
    }
  }, [canNavigate, skipOptions])
  const jumpToStep = useCallback(
    (index: number) => {
      if (canNavigate()) {
        setStepIndex(
          resolveStepIndex(index, skipOptions, index < stepIndex ? 'backward' : 'forward')
        )
      }
    },
    [canNavigate, skipOptions, stepIndex]
  )

  return {
    currentStep: STEPS[stepIndex],
    stepIndex,
    setStepIndex,
    getNextStepIndex,
    skipIntegrations,
    progressSteps,
    progressStepIndex,
    back,
    jumpToStep
  }
}
