import { toast } from 'sonner'
import type { AppState } from '@/store/types'
import { translate } from '@/i18n/i18n'
import { trySavePairedWebAgentLaunchSettings } from '@/runtime/agent-launch-settings/paired-web-agent-launch-settings'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  ONBOARDING_FINAL_STEP,
  ONBOARDING_FLOW_VERSION
} from '../../../../shared/onboarding/onboarding-defaults'
import type { EventProps } from '../../../../shared/telemetry/telemetry-event-classification'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { STEPS, type AgentSurface } from './use-onboarding-flow-types'
import type { ThemeLookSettings } from './onboarding-theme-look-settings'

type TaskSourcesSnapshotProps = EventProps<'onboarding_task_sources_snapshot'>
type TaskSourcesGithubStatus = TaskSourcesSnapshotProps['github_status']
type TaskSourcesLinearStatus = TaskSourcesSnapshotProps['linear_status']
export type TaskSourcesExitAction = TaskSourcesSnapshotProps['exit_action']

export function shouldSkipIntegrationsStep(status: AppState['preflightStatus']): boolean {
  return status?.gh.installed === true
}

export function shouldSkipWindowsTerminalStep(isWindows: boolean): boolean {
  return !isWindows
}

export type OnboardingStepSkipOptions = {
  skipIntegrations: boolean
  skipWindowsTerminal: boolean
}

export function isSkippedStepIndex(index: number, options: OnboardingStepSkipOptions): boolean {
  const step = STEPS[index]
  return (
    (options.skipIntegrations && step?.id === 'integrations') ||
    (options.skipWindowsTerminal && step?.id === 'windows_terminal')
  )
}

export function resolveStepIndex(
  index: number,
  skipOptions: OnboardingStepSkipOptions,
  direction: 'forward' | 'backward'
): number {
  const lastIndex = STEPS.length - 1
  let nextIndex = Math.min(Math.max(index, 0), lastIndex)
  while (isSkippedStepIndex(nextIndex, skipOptions)) {
    const candidate = nextIndex + (direction === 'forward' ? 1 : -1)
    if (candidate < 0 || candidate > lastIndex) {
      return direction === 'forward' ? lastIndex : 0
    }
    nextIndex = candidate
  }
  return nextIndex
}

export function getGitHubTaskSourceStatus(
  status: AppState['preflightStatus'],
  loading: boolean
): TaskSourcesGithubStatus {
  if (loading || !status) {
    return 'checking'
  }
  if (!status.gh.installed) {
    return 'not_installed'
  }
  return status.gh.authenticated ? 'connected' : 'not_authenticated'
}

export function getLinearTaskSourceStatus(
  status: AppState['linearStatus'],
  checked: boolean
): TaskSourcesLinearStatus {
  if (status.connected) {
    return 'connected'
  }
  return checked ? 'not_connected' : 'checking'
}

type OnboardingStepId = (typeof STEPS)[number]['id']

type OnboardingProgressSnapshot = Pick<
  OnboardingState,
  'flowVersion' | 'lastCompletedStep' | 'outcome'
>

export function remapOpenOnboardingLastCompletedStep({
  flowVersion,
  lastCompletedStep,
  outcome
}: OnboardingProgressSnapshot): number {
  if (flowVersion === ONBOARDING_FLOW_VERSION) {
    return lastCompletedStep
  }
  if (outcome === 'completed' && lastCompletedStep >= 4) {
    return ONBOARDING_FINAL_STEP
  }
  // Why: in v3 (four-step, pre-Windows-terminal) step 4 already meant notifications, so resume there.
  if (flowVersion === 3) {
    return Math.min(4, lastCompletedStep)
  }
  // Why: v2 (five-step) and older seven-step data used step 4 for removed agent setup, not integrations.
  if (flowVersion === 2) {
    if (lastCompletedStep === 3) {
      return 2
    }
    if (lastCompletedStep >= 4) {
      return 3
    }
    return lastCompletedStep
  }
  if (lastCompletedStep === 3) {
    return 2
  }
  if (lastCompletedStep === 4) {
    return 2
  }
  if (lastCompletedStep >= 5) {
    return 3
  }
  return lastCompletedStep
}

/** Chat turns on the experimental Chat UI; Terminal turns it off. Unchanged choices write nothing. */
export function agentSurfaceSettingsUpdate(
  settings: Pick<GlobalSettings, 'agentDefaultSurface'> | null | undefined,
  surface: AgentSurface
): Partial<Pick<GlobalSettings, 'agentDefaultSurface'>> {
  const chat = surface === 'chat'
  return (settings?.agentDefaultSurface === 'chat') === chat ? {} : { agentDefaultSurface: surface }
}

type SkippedOnboardingPreferenceOptions = {
  currentStepId: OnboardingStepId
  /** Look settings as the theme step found them; null before it was reached. */
  lookBeforePreview: ThemeLookSettings | null
  settingsTheme: GlobalSettings['theme'] | undefined
  selectedAgent: TuiAgent | null
  agentSurface: AgentSurface
  settings: Pick<GlobalSettings, 'agentDefaultSurface'> | null
  setTheme: (theme: GlobalSettings['theme']) => void
  applyTheme: (theme: GlobalSettings['theme']) => void
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  setError: (message: string | null) => void
}

export async function prepareSkippedOnboardingPreferences({
  currentStepId,
  lookBeforePreview,
  settingsTheme,
  selectedAgent,
  agentSurface,
  settings,
  setTheme,
  applyTheme,
  updateSettings,
  setError
}: SkippedOnboardingPreferenceOptions): Promise<boolean> {
  try {
    // Why: theme tiles save immediately for a stable preview, but skip must not keep this step's choice.
    if (currentStepId === 'theme') {
      const themeToRestore = lookBeforePreview?.theme ?? settingsTheme
      if (themeToRestore) {
        setTheme(themeToRestore)
        applyTheme(themeToRestore)
        await updateSettings({ ...lookBeforePreview, theme: themeToRestore })
      }
    }
    // Later confirms the visible page without replacing an unvisited agent choice.
    if (currentStepId === 'agent_surface' || currentStepId === 'agent') {
      const updates: Partial<GlobalSettings> = agentSurfaceSettingsUpdate(settings, agentSurface)
      const agent = selectedAgent ?? 'blank'
      if (
        currentStepId === 'agent' &&
        !(await trySavePairedWebAgentLaunchSettings({ type: 'default', agent }))
      ) {
        updates.defaultTuiAgent = agent
      }
      if (Object.keys(updates).length > 0) {
        await updateSettings(updates)
      }
    }
    return true
  } catch (err) {
    const message = readIpcErrorDetail(err) ?? String(err)
    setError(message)
    toast.error(
      translate(
        'auto.components.onboarding.use.onboarding.flow.52acfbef51',
        'Could not save progress'
      ),
      { description: message }
    )
    return false
  }
}
