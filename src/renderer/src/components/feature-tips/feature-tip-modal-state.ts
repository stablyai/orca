import type { FeatureInteractionState } from '../../../../shared/feature-education/interactions/feature-interactions'
import {
  FEATURE_TIPS,
  isFeatureTipId,
  type FeatureTip,
  type FeatureTipSeenId
} from '../../../../shared/feature-education/feature-tips'
import type { ChatUiLaunchTipVariant } from '../../../../shared/feature-education/chat-ui-launch-tip-audience'
import {
  botsTipAudience,
  getPendingFeatureTips,
  type FeatureTipSettings
} from './feature-tip-startup-gate'

export function getFeatureTipForModal(args: {
  cliInstalled: boolean
  hasBot: boolean | null
  modalData: Record<string, unknown>
  seenTipIds: readonly FeatureTipSeenId[]
  featureInteractions: FeatureInteractionState
  chatUiLaunchTipVariant: ChatUiLaunchTipVariant
  settings: FeatureTipSettings | null | undefined
  webClient: boolean
  botsEnabled?: boolean
}): FeatureTip | null {
  const modalTipId = isFeatureTipId(args.modalData.tipId) ? args.modalData.tipId : null
  if (modalTipId) {
    // Why: no opener, even one naming the tip, may show it outside main's recorded audience.
    if (modalTipId === 'chat-ui-here' && args.chatUiLaunchTipVariant === 'none') {
      return null
    }
    if (
      modalTipId === 'bots-teammate' &&
      !botsTipAudience(args.settings, args.webClient, args.botsEnabled)
    ) {
      return null
    }
    return FEATURE_TIPS.find((tip) => tip.id === modalTipId) ?? null
  }

  return getPendingFeatureTips(args)[0] ?? null
}
