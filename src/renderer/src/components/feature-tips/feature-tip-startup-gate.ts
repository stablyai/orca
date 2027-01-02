import {
  getCompletedFeatureTipIds,
  getOrderedUnseenFeatureTips,
  type FeatureTip,
  type FeatureTipSeenId
} from '#shared/feature-education/feature-tips'
import { resolveAiVaultSearchSettings } from '#shared/ai-vault/search/ai-vault-search-settings'
import { isBotsEnabled } from '#shared/bots-switch'
import type { CliInstallStatus } from '#shared/cli/cli-install-types'
import type { FeatureInteractionState } from '#shared/feature-education/interactions/feature-interactions'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { ChatUiLaunchTipVariant } from '#shared/feature-education/chat-ui-launch-tip-audience'
import { isOrcaCliAvailableOnPath } from '@/lib/skills/installation/agent-skill-cli-prerequisite'

export function isCliFeatureTipCompleted(status: CliInstallStatus): boolean {
  // Unsupported launch modes cannot complete setup.
  return !status.supported || isOrcaCliAvailableOnPath(status)
}

export type FeatureTipSettings = {
  voice?: GlobalSettings['voice']
  aiVaultSearch?: GlobalSettings['aiVaultSearch']
  botsEnabled?: GlobalSettings['botsEnabled']
  telemetry?: GlobalSettings['telemetry']
}

function isSessionSearchFeatureTipCompleted(
  settings: FeatureTipSettings | null | undefined,
  webClient: boolean
): boolean {
  // Why: the browser client cannot index transcripts, so there is nothing to turn on.
  return webClient || resolveAiVaultSearchSettings(settings).enabled
}

/** Bots are on and this client can make one; a paired web client cannot list or create bots. */
export function botsTipAudience(
  settings: FeatureTipSettings | null | undefined,
  webClient: boolean,
  botsEnabled?: boolean
): boolean {
  return !webClient && (botsEnabled ?? isBotsEnabled(settings))
}

/** Unseen tips whose feature the user has not already set up, in display order. */
export function getPendingFeatureTips(args: {
  seenTipIds: readonly FeatureTipSeenId[]
  cliInstalled: boolean
  /** Null until this computer's bot list is first read. */
  hasBot: boolean | null
  featureInteractions: FeatureInteractionState
  chatUiLaunchTipVariant: ChatUiLaunchTipVariant
  settings: FeatureTipSettings | null | undefined
  webClient: boolean
  botsEnabled?: boolean
}): FeatureTip[] {
  return getOrderedUnseenFeatureTips({
    seenTipIds: new Set(args.seenTipIds),
    telemetry: args.settings?.telemetry,
    completedTipIds: getCompletedFeatureTipIds({
      cliInstalled: args.cliInstalled,
      voiceDictationEnabled: args.settings?.voice?.enabled === true,
      sessionSearchTipCompleted: isSessionSearchFeatureTipCompleted(args.settings, args.webClient),
      chatUiLaunchTipCompleted:
        args.webClient ||
        args.chatUiLaunchTipVariant === 'none' ||
        // Why: recorded on Chat UI at the launch snapshot, so either still on it or switched back on purpose.
        args.chatUiLaunchTipVariant === 'chat-ui-on',
      botsTipCompleted:
        !botsTipAudience(args.settings, args.webClient, args.botsEnabled) || args.hasBot !== false,
      featureInteractions: args.featureInteractions
    })
  })
}

/** Every tip that may wait for its turn in the corner. An audience not yet known holds back only its own tip. */
export function getDueFeatureTips(args: {
  cliInstalled: boolean | null
  /** Null until this computer's bot list is first read. */
  hasBot: boolean | null
  featureTipsSeenIds: readonly FeatureTipSeenId[]
  featureInteractions: FeatureInteractionState
  /** Null until main answers. */
  chatUiLaunchTipVariant: ChatUiLaunchTipVariant | null
  settings: FeatureTipSettings
  webClient: boolean
  botsEnabled?: boolean
}): FeatureTip[] {
  return getPendingFeatureTips({
    ...args,
    cliInstalled: args.cliInstalled ?? true,
    chatUiLaunchTipVariant: args.chatUiLaunchTipVariant ?? 'none',
    seenTipIds: args.featureTipsSeenIds
  })
}
