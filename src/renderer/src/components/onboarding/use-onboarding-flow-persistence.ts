import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useAppStore } from '@/store/index'
import {
  ONBOARDING_FINAL_STEP,
  ONBOARDING_FLOW_VERSION
} from '../../../../shared/onboarding/onboarding-defaults'
import type { EventProps } from '../../../../shared/telemetry/telemetry-event-classification'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentChatPermissionMode } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { AgentSurface, StepId, StepNumber } from './use-onboarding-flow-types'
import { agentSurfaceSettingsUpdate } from './onboarding-flow-state'

export async function persistStep(
  stepNumber: number,
  choseAgent?: boolean
): Promise<OnboardingState> {
  return window.api.onboarding.update({
    flowVersion: ONBOARDING_FLOW_VERSION,
    lastCompletedStep: Math.max(stepNumber, -1),
    ...(choseAgent === undefined ? {} : { checklist: { choseAgent } })
  })
}

function notifyProgressSaveFailure(): void {
  toast.error(
    translate(
      'auto.components.onboarding.use.onboarding.flow.52acfbef51',
      'Could not save progress'
    )
  )
}

function selectedAgentOrBlank(agent: TuiAgent | null): TuiAgent | 'blank' {
  return agent ?? 'blank'
}

/** Apply Yolo to chat defaults only after an explicit toggle; preserve custom modes as with agent arguments. */
export function onboardingChatPermissionSetting(
  current: AgentChatPermissionMode | undefined,
  yolo: boolean,
  chosen: boolean
): Partial<Pick<GlobalSettings, 'nativeChatPermissionMode'>> {
  return !chosen || current === 'accept-edits' || current === 'auto'
    ? {}
    : { nativeChatPermissionMode: yolo ? 'full-access' : 'ask' }
}

export function onboardingPermissionSettingsUpdate(
  settings: GlobalSettings,
  yolo: boolean,
  chosen: boolean
): Partial<GlobalSettings> {
  if (!chosen) {
    return {}
  }
  return {
    // Omit agentPermissionOverrides: a copy from render could undo an override save still in flight.
    agentPermissionDefault: yolo ? 'full-access' : 'own',
    ...onboardingChatPermissionSetting(settings.nativeChatPermissionMode, yolo, chosen)
  }
}

export function buildCompletedOnboardingNotificationSettings(
  notifications: GlobalSettings['notifications']
): GlobalSettings['notifications'] {
  return {
    ...notifications,
    enabled: true,
    agentTaskComplete: true,
    agentNeedsInput: true,
    terminalBell: true
  }
}

type CloseWithDeps = {
  onOnboardingChange: (state: OnboardingState) => void
  startTimeRef: { current: number }
  setError: (msg: string | null) => void
}

export type DismissedExtras = {
  advancedVia: NonNullable<EventProps<'onboarding_dismissed'>['advanced_via']>
  durationMs: number
}

export function buildOnboardingDismissedPayload(
  lastStepReached: StepNumber,
  dismissedExtras?: DismissedExtras
): EventProps<'onboarding_dismissed'> {
  return {
    last_step: lastStepReached,
    ...(dismissedExtras
      ? {
          duration_ms: dismissedExtras.durationMs,
          advanced_via: dismissedExtras.advancedVia
        }
      : {})
  }
}

export function trackOnboardingDismissed(
  lastStepReached: StepNumber,
  dismissedExtras?: DismissedExtras
): void {
  track('onboarding_dismissed', buildOnboardingDismissedPayload(lastStepReached, dismissedExtras))
}

export function useCloseWith({ onOnboardingChange, startTimeRef, setError }: CloseWithDeps) {
  // First close wins across completion/dismissal during persistence, preventing duplicate writes and telemetry.
  const closedRef = useRef(false)
  const closeWith = useCallback(
    async (
      outcome: 'completed' | 'dismissed',
      lastStepReached: StepNumber,
      completedPath?: 'add_project_modal' | 'workspace',
      dismissedExtras?: DismissedExtras
    ): Promise<boolean> => {
      if (closedRef.current) {
        return false
      }
      closedRef.current = true
      let nextState: OnboardingState
      try {
        nextState = await window.api.onboarding.update({
          flowVersion: ONBOARDING_FLOW_VERSION,
          closedAt: Date.now(),
          outcome,
          lastCompletedStep: outcome === 'completed' ? ONBOARDING_FINAL_STEP : -1,
          checklist: { dismissed: outcome === 'dismissed' }
        })
      } catch (err) {
        // A failed write did not close onboarding; release the latch for retry.
        closedRef.current = false
        setError(errorMessage(err))
        notifyProgressSaveFailure()
        return false
      }
      onOnboardingChange(nextState)
      if (outcome === 'completed' && completedPath) {
        const total = Math.max(0, Date.now() - startTimeRef.current)
        // Project selection happens later; repo_added owns is_git_repo telemetry.
        track('onboarding_completed', {
          path: completedPath,
          total_duration_ms: total
        })
      }
      if (outcome === 'dismissed') {
        trackOnboardingDismissed(lastStepReached, dismissedExtras)
      }
      return true
    },
    [onOnboardingChange, startTimeRef, setError]
  )
  return { closeWith, closedRef }
}

type PersistCurrentStepDeps = {
  closedRef: { readonly current: boolean }
  currentStepId: StepId
  agentSurface: AgentSurface
  selectedAgent: TuiAgent | null
  agentInteractedRef: { current: boolean }
  yoloPermissions: boolean
  /** Whether the person flipped Yolo mode in this flow; a replay left untouched keeps chats as set. */
  yoloPermissionsChosen: { readonly current: boolean }
  theme: GlobalSettings['theme']
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  onboardingChecklist: OnboardingState['checklist']
  onOnboardingChange: (state: OnboardingState) => void
  setError: (msg: string | null) => void
}

export type PersistCurrentStepResult = {
  ok: boolean
}

export function usePersistCurrentStep({
  closedRef,
  currentStepId,
  agentSurface,
  selectedAgent,
  agentInteractedRef,
  yoloPermissions,
  yoloPermissionsChosen,
  theme,
  settings,
  updateSettings,
  onboardingChecklist,
  onOnboardingChange,
  setError
}: PersistCurrentStepDeps) {
  return useCallback(async (): Promise<PersistCurrentStepResult> => {
    if (!settings) {
      return { ok: false }
    }
    try {
      if (currentStepId === 'agent_surface') {
        // Why: the Chat UI choice saves with the default agent, so leaving mid-step changes nothing.
        return { ok: true }
      }
      if (currentStepId === 'agent' || currentStepId === 'notifications') {
        if (currentStepId === 'agent') {
          // Continue confirms the visible choice before late detection can replace it during the save.
          agentInteractedRef.current = true
        }
        const defaultTuiAgent = selectedAgentOrBlank(selectedAgent)
        await updateSettings({
          ...agentSurfaceSettingsUpdate(settings, agentSurface),
          defaultTuiAgent,
          ...(currentStepId === 'notifications'
            ? {
                notifications: buildCompletedOnboardingNotificationSettings(settings.notifications)
              }
            : {}),
          ...onboardingPermissionSettingsUpdate(
            settings,
            yoloPermissions,
            yoloPermissionsChosen.current
          )
        })
        const choseAgent = defaultTuiAgent !== 'blank'
        const wasAlreadyChosen = onboardingChecklist.choseAgent
        if (closedRef.current) {
          // Closed while settings saved: keep the fact, but a reopened flow owns the progress.
          await window.api.onboarding.update({ checklist: { choseAgent } })
        } else {
          onOnboardingChange(
            await persistStep(currentStepId === 'agent' ? 1 : ONBOARDING_FINAL_STEP, choseAgent)
          )
        }
        if (choseAgent && !wasAlreadyChosen) {
          track('activation_checklist_item_completed', {
            item: 'choseAgent',
            time_since_completed_ms: 0
          })
        }
        if (currentStepId === 'notifications') {
          useAppStore.getState().recordFeatureInteraction('notifications')
        }
        return { ok: !closedRef.current }
      }
      if (currentStepId === 'theme') {
        await updateSettings({ theme })
        if (!closedRef.current) {
          onOnboardingChange(await persistStep(2))
        }
        return { ok: !closedRef.current }
      }
      if (currentStepId === 'windows_terminal') {
        // Selections already persist; Continue only records page completion for resume/telemetry.
        onOnboardingChange(await persistStep(4))
        return { ok: true }
      }
      if (currentStepId === 'integrations') {
        // Connections persist in their integration slices; this step only records completion.
        onOnboardingChange(await persistStep(3))
        return { ok: true }
      }
      return { ok: false }
    } catch (err) {
      setError(errorMessage(err))
      notifyProgressSaveFailure()
      return { ok: false }
    }
  }, [
    agentInteractedRef,
    agentSurface,
    closedRef,
    currentStepId,
    onboardingChecklist,
    onOnboardingChange,
    selectedAgent,
    settings,
    theme,
    updateSettings,
    yoloPermissions,
    yoloPermissionsChosen,
    setError
  ])
}
