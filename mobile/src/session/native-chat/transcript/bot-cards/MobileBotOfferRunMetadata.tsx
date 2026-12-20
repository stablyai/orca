import { Text, View } from 'react-native'
import { Server } from 'lucide-react-native'
import {
  botCreateOfferAgent,
  type BotCreateOfferAgent
} from '../../../../../../src/shared/bots/bot-create-offer-view'
import type {
  BotOfferDestination,
  BotProposal
} from '../../../../../../src/shared/bots/bot-proposal'
import { botInitial } from '../../../../../../src/shared/bots/bot-avatar-fallback'
import { BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY } from '../../../../../../src/shared/bot-runtime-capabilities'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { botAgentLabel } from '../../../../bots/mobile-bot-sheet-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { BOT_CARD_AVATAR_SIZE, MobileBotCardFrame, MobileBotCardWhy } from './MobileBotCardFrame'
import { MobileGoogleSetupOnComputer } from './MobileGoogleSetupCardParts'
import { mobileNativeChatSessionOptionSay } from '../../input/session-options/native-chat-session-option-copy'
import { mobileBotCreateOfferSay } from './mobile-bot-card-copy'

export function MobileBotOfferRunMetadata({
  host,
  runs,
  fontScale
}: {
  host?: string
  runs: BotCreateOfferAgent | null
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const text = [styles.runText, scaledType(typography.metaSize, fontScale, 4)]
  const separator = (
    <Text aria-hidden style={[text, styles.separator]}>
      ·
    </Text>
  )
  return host || runs ? (
    <View style={styles.clip}>
      <View style={styles.runMetadata}>
        {host ? (
          <View style={styles.runPart}>
            {separator}
            <Server size={12} color={colors.textMuted} />
            <Text style={text}>{host}</Text>
          </View>
        ) : null}
        {runs ? (
          <View accessible accessibilityLabel={runs.label} style={styles.runPart}>
            {separator}
            <MobileAgentIcon agentId={runs.agent} size={12} />
            <Text style={text}>{runs.text}</Text>
          </View>
        ) : null}
      </View>
    </View>
  ) : null
}

export function MobileRemoteBotOfferCard({
  proposal,
  destination,
  fontScale
}: {
  proposal: BotProposal
  destination: BotOfferDestination
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const canAccept = useRouteCapability(BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY)
  const runs = botCreateOfferAgent(
    proposal,
    null,
    { kind: 'ready' },
    botAgentLabel,
    mobileBotCreateOfferSay(t),
    undefined,
    mobileNativeChatSessionOptionSay(t)
  )
  return (
    <MobileBotCardFrame
      tile={
        <MobileBotAvatar
          avatar={{ kind: 'text', text: botInitial(proposal.name) }}
          size={BOT_CARD_AVATAR_SIZE}
        />
      }
      title={proposal.name}
      why={
        <>
          <MobileBotCardWhy fontScale={fontScale}>
            {t('chat.botCards.offer.heading', 'New bot')}
          </MobileBotCardWhy>
          <MobileBotOfferRunMetadata host={destination.label} runs={runs} fontScale={fontScale} />
        </>
      }
      fontScale={fontScale}
    >
      <MobileGoogleSetupOnComputer
        text={
          canAccept
            ? t('chat.botCards.offer.respondOnDesktop', 'Open this chat on desktop to respond.')
            : t(
                'chat.botCards.offer.updateAndRespondOnDesktop',
                'Update the proposing server and open this chat on desktop.'
              )
        }
        fontScale={fontScale}
      />
    </MobileBotCardFrame>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  clip: { overflow: 'hidden' },
  runMetadata: { flexDirection: 'row', flexWrap: 'wrap', marginLeft: -spacing.md },
  runPart: { maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  runText: { flexShrink: 1, color: colors.textMuted },
  separator: {
    width: spacing.md,
    flexShrink: 0,
    marginRight: -spacing.xs,
    textAlign: 'center'
  }
}))
