import { useCallback, useEffect, useRef, useState } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import { ONBOARDING_FINAL_STEP } from '#shared/onboarding/onboarding-defaults'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getGitHubTaskSourceStatus,
  getLinearTaskSourceStatus,
  type TaskSourcesExitAction
} from './onboarding-flow-state'
import type { StepNumber, STEPS } from './use-onboarding-flow-types'
import { buildWindowsTerminalSnapshotPayload } from './windows-terminal-onboarding-telemetry'
type OnboardingTelemetryArgs = {
  settings: GlobalSettings | null
  remappedLastCompletedStep: number
  currentStep: (typeof STEPS)[number]
  /** A treatment remount waiting on settings shows a loading screen, not the step. */
  waitingForSettings: boolean
}

export type OnboardingFlowTelemetry = ReturnType<typeof useOnboardingFlowTelemetry>

/** Reports the flow's progress, and knows when the flow and its current step began. */
export function useOnboardingFlowTelemetry({
  settings,
  remappedLastCompletedStep,
  currentStep,
  waitingForSettings
}: OnboardingTelemetryArgs) {
  const preflightStatus = useAppStoreKey('preflightStatus')
  const preflightStatusLoading = useAppStoreKey('preflightStatusLoading')
  const linearStatus = useAppStoreKey('linearStatus')
  const linearStatusChecked = useAppStoreKey('linearStatusChecked')
  const [flowStartedAt] = useState(() => Date.now())
  const flowStartedAtRef = useRef<number>(flowStartedAt)
  const startedTrackedRef = useRef(false)
  useEffect(() => {
    if (startedTrackedRef.current) {
      return
    }
    startedTrackedRef.current = true
    const lastCompleted = remappedLastCompletedStep
    track(
      'onboarding_started',
      lastCompleted >= 1 && lastCompleted < ONBOARDING_FINAL_STEP
        ? { resumed_from_step: lastCompleted as StepNumber }
        : {}
    )
  }, [remappedLastCompletedStep])

  const [initialStepStartedAt] = useState(() => Date.now())
  const stepStartedAtRef = useRef<number>(initialStepStartedAt)
  // Keyed by step number, not page: the Chat/Terminal and agent pages are one step 1 view and duration.
  // Settings that reload on the same step must not count it as viewed twice.
  const viewedStepRef = useRef<string | null>(null)
  useEffect(() => {
    const viewed = `${currentStep.stepNumber}:${currentStep.valueKind}`
    if (waitingForSettings || viewedStepRef.current === viewed) {
      return
    }
    viewedStepRef.current = viewed
    stepStartedAtRef.current = Date.now()
    track('onboarding_step_viewed', {
      step: currentStep.stepNumber,
      value_kind: currentStep.valueKind
    })
  }, [currentStep.stepNumber, currentStep.valueKind, waitingForSettings])

  const consumeStepDurationMs = useCallback((): number => {
    return Math.max(0, Date.now() - stepStartedAtRef.current)
  }, [])

  const trackTaskSourcesSnapshot = useCallback(
    (
      exitAction: TaskSourcesExitAction,
      durationMs: number,
      advancedVia: 'button' | 'keyboard'
    ): void => {
      const payload: EventProps<'onboarding_task_sources_snapshot'> = {
        github_status: getGitHubTaskSourceStatus(preflightStatus, preflightStatusLoading),
        linear_status: getLinearTaskSourceStatus(linearStatus, linearStatusChecked),
        exit_action: exitAction,
        duration_ms: durationMs,
        advanced_via: advancedVia
      }
      track('onboarding_task_sources_snapshot', payload)
    },
    [linearStatus, linearStatusChecked, preflightStatus, preflightStatusLoading]
  )

  const trackCurrentStepCompleted = useCallback(
    (advancedVia: 'button' | 'keyboard'): void => {
      // Step 1 spans the Chat/Terminal page and the agent page; only the agent page completes it.
      if (currentStep.id === 'agent_surface') {
        return
      }
      const durationMs = consumeStepDurationMs()
      track('onboarding_step_completed', {
        step: currentStep.stepNumber,
        value_kind: currentStep.valueKind,
        duration_ms: durationMs,
        advanced_via: advancedVia
      })
      if (currentStep.id === 'integrations') {
        trackTaskSourcesSnapshot('continue', durationMs, advancedVia)
      }
      if (currentStep.id === 'windows_terminal') {
        track(
          'onboarding_windows_terminal_snapshot',
          buildWindowsTerminalSnapshotPayload({
            settings,
            exitAction: 'continue',
            durationMs,
            advancedVia
          })
        )
      }
    },
    [
      consumeStepDurationMs,
      currentStep.id,
      currentStep.stepNumber,
      currentStep.valueKind,
      settings,
      trackTaskSourcesSnapshot
    ]
  )
  return {
    flowStartedAtRef,
    consumeStepDurationMs,
    trackTaskSourcesSnapshot,
    trackCurrentStepCompleted
  }
}
