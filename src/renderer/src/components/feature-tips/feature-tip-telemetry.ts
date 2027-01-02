import { isFirstShowing } from '@/lib/notifications/corner-card-turns'
import { normalizeAgentDefaultSurface } from '#shared/native-chat/settings/native-chat-providers'
import { isChatUiLaunchTipTargeted } from '#shared/feature-education/feature-tips'
import { track } from '@/diagnostics/telemetry/telemetry'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { ChatUiLaunchTipVariant } from '#shared/feature-education/chat-ui-launch-tip-audience'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

type OrcaCliFeatureTipSource = EventProps<'orca_cli_feature_tip_shown'>['source']
type OrcaCliFeatureTipSetupResult = EventProps<'orca_cli_feature_tip_setup_result'>['result']
type CmdJPaletteFeatureTipSource = EventProps<'cmd_j_palette_feature_tip_shown'>['source']

export function getOrcaCliFeatureTipTelemetrySource(value: unknown): OrcaCliFeatureTipSource {
  return value === 'app_open' ? 'app_open' : 'manual'
}

export function trackOrcaCliFeatureTipShown(source: OrcaCliFeatureTipSource): void {
  track('orca_cli_feature_tip_shown', { source })
}

export function trackOrcaCliFeatureTipSetupClicked(source: OrcaCliFeatureTipSource): void {
  track('orca_cli_feature_tip_setup_clicked', { source })
}

export function trackOrcaCliFeatureTipSetupResult(
  source: OrcaCliFeatureTipSource,
  result: OrcaCliFeatureTipSetupResult
): void {
  track('orca_cli_feature_tip_setup_result', { source, result })
}

export function trackCmdJPaletteFeatureTipShown(source: CmdJPaletteFeatureTipSource): void {
  track('cmd_j_palette_feature_tip_shown', { source })
}

export function trackCmdJPaletteFeatureTipAcknowledged(source: CmdJPaletteFeatureTipSource): void {
  track('cmd_j_palette_feature_tip_acknowledged', { source })
}

type ChatUiFeatureTipAction = EventProps<'chat_ui_feature_tip_action'>['action']
type ShownChatUiLaunchTipVariant = Exclude<ChatUiLaunchTipVariant, 'none'>

const CHAT_UI_LAUNCH_TIP_EXPERIMENT_VERSION = 'corner-card-v3'

const CHAT_UI_TIP_TELEMETRY_VARIANT = {
  'chat-ui-off': 'chat_ui_off',
  'chat-ui-on': 'chat_ui_on'
} as const satisfies Record<
  ShownChatUiLaunchTipVariant,
  EventProps<'chat_ui_feature_tip_shown'>['variant']
>

export function trackChatUiFeatureTipShown(variant: ChatUiLaunchTipVariant): void {
  if (variant !== 'none') {
    track('chat_ui_feature_tip_shown', {
      variant: CHAT_UI_TIP_TELEMETRY_VARIANT[variant],
      launch_tip_experiment_version: CHAT_UI_LAUNCH_TIP_EXPERIMENT_VERSION
    })
  }
}

export function trackChatUiFeatureTipAction(
  variant: ChatUiLaunchTipVariant,
  action: ChatUiFeatureTipAction
): void {
  if (variant !== 'none') {
    track('chat_ui_feature_tip_action', {
      variant: CHAT_UI_TIP_TELEMETRY_VARIANT[variant],
      action,
      launch_tip_experiment_version: CHAT_UI_LAUNCH_TIP_EXPERIMENT_VERSION
    })
  }
}

/** Nobody on Chat UI gets the tip; on the terminal, only profiles known to have switched back stay out. */
export function shouldSuppressAutomaticChatUiLaunchTip(
  settings: Pick<GlobalSettings, 'telemetry' | 'agentDefaultSurface'> | null
): boolean {
  if (normalizeAgentDefaultSurface(settings?.agentDefaultSurface) === 'chat') {
    return true
  }
  // Why: not-switched targeting recorded the profile on Chat UI, so on the terminal now it switched back.
  const targeting = settings?.telemetry?.chatUiLaunchTipTargeting
  return (
    isChatUiLaunchTipTargeted(settings?.telemetry) &&
    targeting?.mode === 'not-switched' &&
    targeting.eligible !== true
  )
}

export function trackChatUiFeatureTipExposure(
  variant: ChatUiLaunchTipVariant,
  settings: Pick<GlobalSettings, 'telemetry' | 'agentDefaultSurface'> | null
): boolean {
  if (variant === 'none' || !isFirstShowing('chat-ui-here')) {
    return false
  }
  track('chat_ui_feature_tip_exposure', {
    launch_tip_experiment_version: CHAT_UI_LAUNCH_TIP_EXPERIMENT_VERSION,
    variant: CHAT_UI_TIP_TELEMETRY_VARIANT[variant],
    launch_tip_cohort:
      settings?.telemetry?.chatUiLaunchTipRolloutCohort ??
      settings?.telemetry?.chatUiLaunchTipCohort ??
      'unassigned',
    shown: !shouldSuppressAutomaticChatUiLaunchTip(settings),
    ...(settings?.telemetry?.chatUiLaunchTipTargeting
      ? { targeting: settings.telemetry.chatUiLaunchTipTargeting.mode }
      : {})
  })
  return true
}

export function trackAgentDefaultSurfaceChanged(
  props: EventProps<'agent_default_surface_changed'>
): void {
  if (props.from_mode !== props.to_mode) {
    track('agent_default_surface_changed', props)
  }
}
