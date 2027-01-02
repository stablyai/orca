import { useCallback, useRef, useState } from 'react'
import { applyDocumentTheme } from '@/app-shell/appearance/document-theme'
import { translate } from '@/i18n/i18n'
import { launchOnboardingCompletionAgent } from './onboarding-completion-agent-launch'
import { ONBOARDING_FINAL_STEP } from '#shared/onboarding/onboarding-defaults'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { OnboardingState } from '#shared/onboarding/onboarding-state-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { appStoreActions } from '@/store/actions'
import { persistStep, useCloseWith, usePersistCurrentStep } from './use-onboarding-flow-persistence'
import {
  executionHostIdFor,
  notifyProgressNotSaved,
  permissionOptOutUpdate,
  trackStepSkipped
} from './onboarding-step-exit'
import { STEPS } from './use-onboarding-flow-types'
import type { OnboardingSteps } from './use-onboarding-steps'
import type { OnboardingAgentChoice } from './use-onboarding-agent-choice'
import type { OnboardingThemeChoice } from './use-onboarding-theme-preview'
import type { OnboardingFlowTelemetry } from './use-onboarding-flow-telemetry'
import { captureThemeLookSettings } from './onboarding-theme-look-settings'
import { prepareSkippedOnboardingPreferences } from './onboarding-flow-state'

type OnboardingFlowActionsArgs = {
  settings: GlobalSettings | null
  canNavigate: () => boolean
  selectedWorkspaceId: string | null
  /** The Unified sidebar's start page needs no project; the classic one ends setup by adding one. */
  needsProject: boolean
  steps: OnboardingSteps
  agent: OnboardingAgentChoice
  theme: OnboardingThemeChoice
  telemetry: OnboardingFlowTelemetry
  onboardingChecklist: OnboardingState['checklist']
  onOnboardingChange: (state: OnboardingState) => void
}

function continueLabel(): string {
  return translate('components.onboarding.flow.actions.continue', 'Continue')
}

function openingAddProjectLabel(): string {
  return translate('components.onboarding.flow.actions.openingAddProject', 'Opening Add Project...')
}

/** Continue, Set up later and Skip: what each saves, and where it leads. */
export function useOnboardingFlowActions({
  settings,
  canNavigate,
  selectedWorkspaceId: worktreeId,
  needsProject,
  steps: { currentStep, stepIndex, setStepIndex, getNextStepIndex },
  agent: { selectedAgent, agentSurface, interactedRef, yoloPermissions, yoloPermissionsChosen },
  theme: { theme, putThemeBack, lookBaseline },
  telemetry,
  onboardingChecklist,
  onOnboardingChange
}: OnboardingFlowActionsArgs) {
  const { flowStartedAtRef, consumeStepDurationMs } = telemetry
  const { trackCurrentStepCompleted, trackTaskSourcesSnapshot } = telemetry
  const openModal = appStoreActions.openModal
  const updateSettings = appStoreActions.updateSettingsOrThrow
  const [busyLabel, setBusyLabel] = useState<string | null>(null)
  const [, setError] = useState<string | null>(null)
  const { closeWith, closedRef } = useCloseWith({
    onOnboardingChange,
    startTimeRef: flowStartedAtRef,
    setError
  })
  const persistCurrentStep = usePersistCurrentStep({
    closedRef,
    currentStepId: currentStep.id,
    agentSurface,
    selectedAgent,
    agentInteractedRef: interactedRef,
    yoloPermissions,
    yoloPermissionsChosen,
    theme,
    settings,
    updateSettings,
    onboardingChecklist,
    onOnboardingChange,
    setError
  })
  // Latch synchronously: busyLabel commits too late to stop shortcut autorepeat from skipping a step.
  const nextInFlightRef = useRef(false)
  const complete = useCallback(
    async (
      workspaceExecutionHostId: Parameters<typeof launchOnboardingCompletionAgent>[2],
      path: 'workspace' | 'add_project_modal',
      agent?: TuiAgent | null
    ): Promise<boolean> => {
      const closed = await closeWith('completed', ONBOARDING_FINAL_STEP, path)
      if (closed && !worktreeId && path === 'add_project_modal') {
        openModal('add-repo')
      } else if (closed && worktreeId) {
        await launchOnboardingCompletionAgent(worktreeId, agent, workspaceExecutionHostId)
      }
      return closed
    },
    [closeWith, openModal, worktreeId]
  )

  const next = useCallback(
    async (advancedVia: 'button' | 'keyboard' = 'button') => {
      if (!canNavigate() || nextInFlightRef.current || busyLabel) {
        return
      }
      nextInFlightRef.current = true
      const agent = selectedAgent
      const workspaceExecutionHostId = executionHostIdFor(worktreeId)
      try {
        const result = await persistCurrentStep()
        if (result.ok && canNavigate()) {
          trackCurrentStepCompleted(advancedVia)
          if (currentStep.id === 'notifications') {
            setBusyLabel(needsProject ? openingAddProjectLabel() : continueLabel())
            await complete(
              workspaceExecutionHostId,
              needsProject ? 'add_project_modal' : 'workspace',
              agent
            )
            return
          }
          const nextIndex = getNextStepIndex(stepIndex)
          const skippedThroughStepNumber = STEPS[nextIndex].stepNumber - 1
          if (skippedThroughStepNumber > currentStep.stepNumber) {
            // Why: skipped optional pages must still persist progress at the next visible page.
            try {
              onOnboardingChange(await persistStep(skippedThroughStepNumber))
            } catch (err) {
              notifyProgressNotSaved(err)
            }
          }
          if (canNavigate()) {
            setStepIndex(nextIndex)
          }
        }
      } finally {
        setBusyLabel(null)
        nextInFlightRef.current = false
      }
    },
    [
      busyLabel,
      canNavigate,
      complete,
      currentStep.id,
      currentStep.stepNumber,
      getNextStepIndex,
      worktreeId,
      needsProject,
      selectedAgent,
      onOnboardingChange,
      persistCurrentStep,
      stepIndex,
      trackCurrentStepCompleted,
      setBusyLabel,
      setStepIndex
    ]
  )

  const setUpLater = useCallback(async () => {
    if (
      !canNavigate() ||
      nextInFlightRef.current ||
      busyLabel ||
      currentStep.id === 'notifications' ||
      (currentStep.id === 'agent' && yoloPermissionsChosen.current && !settings)
    ) {
      return
    }
    nextInFlightRef.current = true
    const workspaceExecutionHostId = executionHostIdFor(worktreeId)
    const agent = currentStep.id === 'agent' ? selectedAgent : undefined
    const durationMs = consumeStepDurationMs()
    setError(null)
    setBusyLabel(continueLabel())
    try {
      const preferencesSaved = await prepareSkippedOnboardingPreferences({
        currentStepId: currentStep.id,
        lookBeforePreview: lookBaseline ? captureThemeLookSettings(lookBaseline) : null,
        settingsTheme: settings?.theme,
        selectedAgent,
        agentSurface,
        settings,
        permissionUpdate:
          currentStep.id === 'agent'
            ? permissionOptOutUpdate(settings, yoloPermissions, yoloPermissionsChosen)
            : {},
        setTheme: putThemeBack,
        applyTheme: applyDocumentTheme,
        updateSettings,
        setError
      })
      if (
        !preferencesSaved ||
        !canNavigate() ||
        !(await complete(workspaceExecutionHostId, 'workspace', agent))
      ) {
        return
      }
      trackStepSkipped({ step: currentStep, settings, durationMs, trackTaskSourcesSnapshot })
    } finally {
      setBusyLabel(null)
      nextInFlightRef.current = false
    }
  }, [
    busyLabel,
    canNavigate,
    complete,
    consumeStepDurationMs,
    currentStep,
    agentSurface,
    selectedAgent,
    settings,
    trackTaskSourcesSnapshot,
    updateSettings,
    setBusyLabel,
    setError,
    putThemeBack,
    lookBaseline,
    worktreeId,
    yoloPermissions,
    yoloPermissionsChosen
  ])

  const dismissOnboarding = useCallback(
    async (advancedVia: 'button' | 'keyboard' = 'button'): Promise<boolean> => {
      if (!canNavigate() || busyLabel) {
        return false
      }
      setError(null)
      return closeWith('dismissed', currentStep.stepNumber, undefined, {
        durationMs: consumeStepDurationMs(),
        advancedVia
      })
    },
    [busyLabel, canNavigate, closeWith, consumeStepDurationMs, currentStep.stepNumber, setError]
  )

  return { busyLabel, next, setUpLater, dismissOnboarding }
}
