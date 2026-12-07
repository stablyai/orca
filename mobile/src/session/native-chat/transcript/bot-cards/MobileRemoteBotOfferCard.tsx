import { botInitial } from '../../../../../../src/shared/bots/bot-avatar-fallback'
import { botCreateOfferLaunchLine } from '../../../../../../src/shared/bots/bot-create-offer-view'
import type {
  BotCreateOfferRecord,
  BotOfferDestination
} from '../../../../../../src/shared/bots/bot-proposal'
import { BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY } from '../../../../../../src/shared/bot-runtime-capabilities'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { mobileBotCreateOfferSay } from './mobile-bot-card-copy'
import { mobileNativeChatSessionOptionSay } from '../../input/session-options/native-chat-session-option-copy'
import { BOT_CARD_AVATAR_SIZE, MobileBotCardFrame, MobileBotCardMeta } from './MobileBotCardFrame'

export function MobileRemoteBotOfferCard({
  offer: { proposal },
  destination,
  fontScale
}: {
  offer: BotCreateOfferRecord
  destination: BotOfferDestination
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const say = mobileBotCreateOfferSay(t)
  const canAccept = useRouteCapability(BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY)
  const host = destination.label
  const launchLine = botCreateOfferLaunchLine(
    proposal,
    undefined,
    say,
    mobileNativeChatSessionOptionSay(t)
  )
  return (
    <MobileBotCardFrame
      avatar={
        <MobileBotAvatar
          avatar={{ kind: 'text', text: botInitial(proposal.name) }}
          size={BOT_CARD_AVATAR_SIZE}
        />
      }
      heading={t('chat.botCards.offer.heading', 'New bot')}
      title={proposal.name}
      meta={
        <MobileBotCardMeta fontScale={fontScale} lines={3}>
          {canAccept
            ? t(
                'chat.botCards.offer.remoteDesktop',
                'Runs on {{host}}. Open this chat on desktop to respond.',
                { host }
              )
            : t(
                'chat.botCards.offer.remoteUpdate',
                'Runs on {{host}}. Update the proposing server and open this chat on desktop.',
                { host }
              )}
        </MobileBotCardMeta>
      }
      fontScale={fontScale}
    >
      {launchLine ? (
        <MobileBotCardMeta fontScale={fontScale} lines={2}>
          {launchLine}
        </MobileBotCardMeta>
      ) : null}
    </MobileBotCardFrame>
  )
}
