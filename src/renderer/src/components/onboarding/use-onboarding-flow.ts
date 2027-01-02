import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectOnboardingWorkspaceId } from './onboarding-workspace-selection'
import { resolvePaintedTheme } from '@/app-shell/appearance/terminal-app-theme'
import { track } from '@/diagnostics/telemetry/telemetry'
import { buildAgentPickedPayload } from './agent-picked-payload'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { OnboardingState } from '#shared/onboarding/onboarding-state-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { STEPS, stepIndexAfterCompletedStep } from './use-onboarding-flow-types'
import { useInitialAgentPick } from './use-initial-agent-pick'
import { useOnboardingAgentSurface } from './use-onboarding-agent-surface'
import { useThemeLookBaseline, useThemePreview } from './use-onboarding-theme-preview'
import { useCloseWith, usePersistCurrentStep } from './use-onboarding-flow-persistence'
import {
  resolveOnboardingSettingsHydration,
  useOnboardingSettingsGate
} from './onboarding-settings-hydration'
import { useOnboardingYoloPermissions } from './use-onboarding-yolo-permissions'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import {
  isSkippedStepIndex,
  remapOpenOnboardingLastCompletedStep,
  resolveStepIndex,
  shouldSkipIntegrationsStep,
  shouldSkipWindowsTerminalStep,
  type OnboardingStepSkipOptions
} from './onboarding-flow-state'
import { useOnboardingIntegrationsAutoAdvance } from './use-onboarding-integrations-auto-advance'
import { useOnboardingFlowActions } from './use-onboarding-flow-actions'
import { useOnboardingFlowTelemetry } from './use-onboarding-flow-telemetry'
import { appStoreActions } from '@/store/actions'

function useProgressSteps(stepIndex: number, skipOptions: OnboardingStepSkipOptions) {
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
  return { progressSteps, progressStepIndex }
}

export function useOnboardingFlow(
  onboarding: OnboardingState,
  onOnboardingChange: (state: OnboardingState) => void
) {
  const settings = useAppStoreKey('settings')
  const { waitingForSettings, canNavigate } = useOnboardingSettingsGate(settings)
  const updateSettingsOrThrow = appStoreActions.updateSettingsOrThrow
  const detectedAgentIds = useAppStoreKey('detectedAgentIds')
  const isDetectingAgents = useAppStoreFields(
    ['isDetectingAgents', 'isRefreshingAgents'],
    (s) => s.isDetectingAgents || s.isRefreshingAgents
  )
  const pathSource = useAppStoreKey('pathSource')
  const pathFailureReason = useAppStoreKey('pathFailureReason')
  const openModal = appStoreActions.openModal
  const selectedWorkspaceId = useAppStore(selectOnboardingWorkspaceId)
  const needsProject = selectedWorkspaceId === null && settings?.experimentalUnifiedSidebar !== true
  const preflightStatus = useAppStoreKey('preflightStatus')
  const preflightStatusChecked = useAppStoreKey('preflightStatusChecked')
  const preflightStatusLoading = useAppStoreKey('preflightStatusLoading')
  const refreshPreflightStatus = appStoreActions.refreshPreflightStatus
  const linearStatus = useAppStoreKey('linearStatus')
  const linearStatusChecked = useAppStoreKey('linearStatusChecked')
  // Why: renderToStaticMarkup uses Zustand's initial snapshot; the sync read keeps tests and the first client render aligned.
  const effectivePreflightStatus = preflightStatus ?? useAppStore.getState().preflightStatus

  const skipIntegrations = shouldSkipIntegrationsStep(effectivePreflightStatus)
  const skipWindowsTerminal = shouldSkipWindowsTerminalStep(isWindowsUserAgent())
  const skipOptions = useMemo(
    () => ({ skipIntegrations, skipWindowsTerminal }),
    [skipIntegrations, skipWindowsTerminal]
  )
  const remappedLastCompletedStep = remapOpenOnboardingLastCompletedStep(onboarding)
  const agentStepCompleted = remappedLastCompletedStep >= 1
  const initialStep = resolveStepIndex(
    stepIndexAfterCompletedStep(remappedLastCompletedStep),
    skipOptions,
    'forward'
  )
  const [stepIndex, setStepIndex] = useState(initialStep)
  const [selectedAgent, setSelectedAgent] = useState<TuiAgent | null>(
    settings?.defaultTuiAgent && settings.defaultTuiAgent !== 'blank'
      ? settings.defaultTuiAgent
      : null
  )
  const { yoloPermissions, yoloPermissionsChosen, setYoloPermissionsInteractive } =
    useOnboardingYoloPermissions(settings)
  const [theme, setTheme] = useState<GlobalSettings['theme']>(settings?.theme ?? 'dark')
  const [busyLabel, setBusyLabel] = useState<string | null>(null)
  const [, setError] = useState<string | null>(null)

  // Settings arrive after lazy initialization; sync before commit unless the user already edited.
  const themeInteractedRef = useRef(false)
  const agentInteractedRef = useRef(false)
  const [settingsHydrated, setSettingsHydrated] = useState(settings != null)
  const settingsHydration = resolveOnboardingSettingsHydration({
    settings,
    settingsHydrated,
    themeInteracted: themeInteractedRef.current,
    agentInteracted: agentInteractedRef.current,
    currentTheme: theme,
    currentAgent: selectedAgent
  })
  if (settingsHydration) {
    setSettingsHydrated(settingsHydration.settingsHydrated)
    if (settingsHydration.theme !== undefined) {
      setTheme(settingsHydration.theme)
    }
    if (settingsHydration.selectedAgent !== undefined) {
      setSelectedAgent(settingsHydration.selectedAgent)
    }
  }

  const setThemeInteractive = useCallback((value: GlobalSettings['theme']) => {
    themeInteractedRef.current = true
    setTheme(value)
  }, [])
  const detectedAgentIdsRef = useRef<readonly TuiAgent[]>(detectedAgentIds ?? [])
  const isDetectingRef = useRef<boolean>(isDetectingAgents)
  const selectedAgentRef = useRef(selectedAgent)
  // Stable selection handlers need current hydration evidence at click time.
  const pathSourceRef = useRef(pathSource)
  const pathFailureReasonRef = useRef(pathFailureReason)
  selectedAgentRef.current = selectedAgent
  detectedAgentIdsRef.current = detectedAgentIds ?? []
  isDetectingRef.current = isDetectingAgents
  pathSourceRef.current = pathSource
  pathFailureReasonRef.current = pathFailureReason
  const setSelectedAgentInteractive = useCallback(
    (value: TuiAgent | null, fromCollapsedSection = false) => {
      agentInteractedRef.current = true
      const prev = selectedAgentRef.current
      setSelectedAgent(value)
      if (value === null || value === prev) {
        return
      }
      // Track picks at click time so telemetry captures changes before step completion.
      track(
        'onboarding_agent_picked',
        buildAgentPickedPayload({
          agent: value,
          detectedAgentIds: detectedAgentIdsRef.current,
          isDetecting: isDetectingRef.current,
          fromCollapsedSection,
          pathSource: pathSourceRef.current,
          pathFailureReason: pathFailureReasonRef.current
        })
      )
    },
    []
  )

  const { agentSurface, setAgentSurface, chatAgents, chatDetected, refreshDetectedAgents } =
    useOnboardingAgentSurface({
      settings,
      // Step 1 saves the surface, so only a flow that finished it has a choice to reflect.
      surfaceChosen: agentStepCompleted,
      selectedAgent,
      agentInteractedRef,
      setSelectedAgent
    })

  const detectedSet = useMemo(() => new Set(detectedAgentIds ?? []), [detectedAgentIds])
  const currentStep = STEPS[stepIndex]
  const { progressSteps, progressStepIndex } = useProgressSteps(stepIndex, skipOptions)
  const [initialStartTime] = useState(() => Date.now())
  const startTimeRef = useRef<number>(initialStartTime)

  // Read here, not in a hook: the system's light or dark mode is no render input React can track.
  const paintedTheme = resolvePaintedTheme(settings, settings?.theme ?? 'dark')
  const [themeLookBaseline, setThemeLookBaseline] = useThemeLookBaseline(currentStep.id, settings)
  const previewTheme = resolvePaintedTheme(settings, theme)
  const paintedThemeRef = useThemePreview(paintedTheme, previewTheme)

  useEffect(() => {
    void refreshPreflightStatus()
  }, [refreshPreflightStatus])

  const getNextStepIndex = useCallback(
    (idx: number): number => resolveStepIndex(idx + 1, skipOptions, 'forward'),
    [skipOptions]
  )

  useOnboardingIntegrationsAutoAdvance({
    canNavigate,
    waitingForSettings,
    currentStep,
    getNextStepIndex,
    onOnboardingChange,
    preflightStatusChecked,
    skipIntegrations,
    stepIndex,
    setStepIndex
  })

  const {
    consumeStepDurationMs,
    setLifecycleRootRef,
    trackTaskSourcesSnapshot,
    trackCurrentStepCompleted
  } = useOnboardingFlowTelemetry({
    settings,
    remappedLastCompletedStep,
    currentStep,
    paintedThemeRef,
    preflightStatus,
    preflightStatusLoading,
    linearStatus,
    linearStatusChecked,
    waitingForSettings
  })

  useInitialAgentPick({
    agentStepCompleted,
    settings,
    refreshDetectedAgents,
    selectedAgentRef,
    setSelectedAgent
  })

  const { closeWith, closedRef } = useCloseWith({
    onOnboardingChange,
    startTimeRef,
    setError
  })

  const persistCurrentStep = usePersistCurrentStep({
    closedRef,
    currentStepId: currentStep.id,
    agentSurface,
    selectedAgent,
    agentInteractedRef,
    yoloPermissions,
    yoloPermissionsChosen,
    theme,
    settings,
    updateSettings: updateSettingsOrThrow,
    onboardingChecklist: onboarding.checklist,
    onOnboardingChange,
    setError
  })

  const { next, setUpLater, dismissOnboarding, back, jumpToStep } = useOnboardingFlowActions({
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
    selectedWorkspaceId,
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
    updateSettings: updateSettingsOrThrow,
    skipOptions
  })

  return {
    settings,
    waitingForSettings,
    canNavigate,
    updateSettings: appStoreActions.updateSettings,
    stepIndex,
    progressSteps,
    progressStepIndex,
    currentStep,
    agentSurface,
    setAgentSurface,
    chatAgents,
    chatDetected,
    selectedAgent,
    setSelectedAgent: setSelectedAgentInteractive,
    yoloPermissions,
    setYoloPermissions: setYoloPermissionsInteractive,
    theme,
    setTheme: setThemeInteractive,
    themeLookBaseline,
    setThemeLookBaseline,
    busyLabel,
    needsProject,
    detectedSet,
    isDetectingAgents,
    next,
    setUpLater,
    dismissOnboarding,
    back,
    jumpToStep,
    setLifecycleRootRef
  }
}
