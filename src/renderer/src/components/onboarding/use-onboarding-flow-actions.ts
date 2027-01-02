import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react'
import { applyDocumentTheme } from '@/app-shell/appearance/document-theme'
import { translate } from '@/i18n/i18n'
import { launchOnboardingCompletionAgent } from './onboarding-completion-agent-launch'
import { ONBOARDING_FINAL_STEP } from '#shared/onboarding/onboarding-defaults'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { OnboardingState } from '#shared/onboarding/onboarding-state-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { persistStep, type PersistCurrentStepResult } from './use-onboarding-flow-persistence'
import {
  executionHostIdFor,
  notifyProgressNotSaved,
  permissionOptOutUpdate,
  trackStepSkipped,
  type TrackTaskSourcesSnapshot
} from './onboarding-step-exit'
import { STEPS, type AgentSurface, type StepNumber } from './use-onboarding-flow-types'
import { captureThemeLookSettings } from './onboarding-theme-look-settings'
import {
  prepareSkippedOnboardingPreferences,
  resolveStepIndex,
  type OnboardingStepSkipOptions
} from './onboarding-flow-state'

type CloseWith = (
  outcome: 'completed' | 'dismissed',
  lastStepReached: StepNumber,
  completedPath?: 'add_project_modal' | 'workspace',
  dismissedExtras?: { advancedVia: 'button' | 'keyboard'; durationMs: number }
) => Promise<boolean>

type OnboardingFlowActionsArgs = {
  canNavigate: () => boolean
  busyLabel: string | null
  setBusyLabel: Dispatch<SetStateAction<string | null>>
  setError: Dispatch<SetStateAction<string | null>>
  currentStep: (typeof STEPS)[number]
  trackCurrentStepCompleted: (advancedVia: 'button' | 'keyboard') => void
  consumeStepDurationMs: () => number
  trackTaskSourcesSnapshot: TrackTaskSourcesSnapshot
  settings: GlobalSettings | null
  persistCurrentStep: () => Promise<PersistCurrentStepResult>
  selectedWorkspaceId: string | null
  /** The Unified sidebar's start page needs no project; the classic one ends setup by adding one. */
  needsProject: boolean
  closeWith: CloseWith
  openModal: (modal: 'add-repo') => void
  getNextStepIndex: (index: number) => number
  onOnboardingChange: (state: OnboardingState) => void
  stepIndex: number
  setStepIndex: Dispatch<SetStateAction<number>>
  selectedAgent: TuiAgent | null
  agentSurface: AgentSurface
  yoloPermissions: boolean
  yoloPermissionsChosen: { readonly current: boolean }
  themeLookBaseline: GlobalSettings | null
  setTheme: Dispatch<SetStateAction<GlobalSettings['theme']>>
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  skipOptions: OnboardingStepSkipOptions
}

function continueLabel(): string {
  return translate('components.onboarding.flow.actions.continue', 'Continue')
}

function openingAddProjectLabel(): string {
  return translate('components.onboarding.flow.actions.openingAddProject', 'Opening Add Project...')
}

export function useOnboardingFlowActions({
  canNavigate,
  busyLabel,
  setBusyLabel,
  setError,
  currentStep,
  consumeStepDurationMs,
  trackCurrentStepCompleted,
  trackTaskSourcesSnapshot,
  settings,
  persistCurrentStep,
  selectedWorkspaceId: worktreeId,
  needsProject,
  closeWith,
  openModal,
  getNextStepIndex,
  onOnboardingChange,
  stepIndex,
  setStepIndex,
  selectedAgent,
  agentSurface,
  yoloPermissions,
  yoloPermissionsChosen,
  themeLookBaseline,
  setTheme,
  updateSettings,
  skipOptions
}: OnboardingFlowActionsArgs) {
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
        lookBeforePreview: themeLookBaseline ? captureThemeLookSettings(themeLookBaseline) : null,
        settingsTheme: settings?.theme,
        selectedAgent,
        agentSurface,
        settings,
        permissionUpdate:
          currentStep.id === 'agent'
            ? permissionOptOutUpdate(settings, yoloPermissions, yoloPermissionsChosen)
            : {},
        setTheme,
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
    setTheme,
    themeLookBaseline,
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

  const back = useCallback(() => {
    if (canNavigate()) {
      setStepIndex((index) => resolveStepIndex(index - 1, skipOptions, 'backward'))
    }
  }, [canNavigate, setStepIndex, skipOptions])

  const jumpToStep = useCallback(
    (idx: number) => {
      if (canNavigate()) {
        setStepIndex(resolveStepIndex(idx, skipOptions, idx < stepIndex ? 'backward' : 'forward'))
      }
    },
    [canNavigate, setStepIndex, skipOptions, stepIndex]
  )

  return { next, setUpLater, dismissOnboarding, back, jumpToStep }
}
