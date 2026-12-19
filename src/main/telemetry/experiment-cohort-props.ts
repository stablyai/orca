import {
  AGENT_HOOK_CONSENT_ACTIVE,
  readAgentHookRolloutV1
} from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { CommonProps } from '../../shared/telemetry/telemetry-event-classification'
import {
  isTelemetryInstallId,
  parseOnboardingAgentSurfaceCohort
} from '../../shared/telemetry/telemetry-settings-types'
import type { Store } from '../persistence/loading-store/store'
import { ensureChatUiLaunchTipCohort } from './chat-ui-launch-tip-cohort'

export function experimentCohortProps(
  store: Store,
  consentActive = AGENT_HOOK_CONSENT_ACTIVE
): Pick<
  CommonProps,
  | 'onboarding_language_v1'
  | 'onboarding_agent_surface_v1'
  | 'chat_ui_launch_tip_v1'
  | 'chat_ui_launch_tip_rollout_v1'
  | 'chat_ui_launch_tip_targeting_v1'
  | 'chat_ui_launch_tip_button_emphasis_v1'
  | 'agent_hook_consent_rollout_v1'
> {
  const cohort = ensureChatUiLaunchTipCohort(store)
  const settings = store.getSettings()
  const telemetry = settings.telemetry
  // Preserve the original cohort to distinguish old controls from new enrollees in expansion analysis.
  const historical = telemetry?.chatUiLaunchTipCohort
  const rollout = telemetry?.chatUiLaunchTipRolloutCohort
  const language = telemetry?.onboardingLanguageCohort
  const agentSurface = isTelemetryInstallId(telemetry?.installId)
    ? parseOnboardingAgentSurfaceCohort(telemetry?.onboardingAgentSurfaceCohort)
    : undefined
  const buttonEmphasis = telemetry?.chatUiLaunchTipButtonEmphasis
  const targeting =
    cohort === 'treatment' ||
    cohort === 'treatment-live-switch' ||
    cohort === 'treatment-swapped-buttons' ||
    cohort === 'treatment-center'
      ? telemetry?.chatUiLaunchTipTargeting?.mode
      : undefined
  const agentHookRollout = consentActive ? readAgentHookRolloutV1(settings) : 'unassigned'
  return {
    ...(agentSurface ? { onboarding_agent_surface_v1: agentSurface } : {}),
    onboarding_language_v1:
      language === 'control' || language === 'treatment' ? language : undefined,
    chat_ui_launch_tip_v1:
      historical === 'control' ||
      historical === 'treatment' ||
      historical === 'treatment-live-switch' ||
      historical === 'treatment-swapped-buttons' ||
      historical === 'treatment-center'
        ? historical
        : undefined,
    chat_ui_launch_tip_rollout_v1:
      rollout === 'control' || rollout === 'treatment' ? rollout : undefined,
    chat_ui_launch_tip_button_emphasis_v1:
      buttonEmphasis === 'normal' || buttonEmphasis === 'swapped' ? buttonEmphasis : undefined,
    chat_ui_launch_tip_targeting_v1:
      targeting === 'all' || targeting === 'eligible-harnesses' || targeting === 'not-switched'
        ? targeting
        : undefined,
    agent_hook_consent_rollout_v1:
      agentHookRollout === 'control' || agentHookRollout === 'treatment'
        ? agentHookRollout
        : undefined
  }
}
