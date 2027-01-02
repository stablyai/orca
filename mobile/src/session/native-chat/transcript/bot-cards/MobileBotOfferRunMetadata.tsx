import { Text, View } from 'react-native'
import { Server } from 'lucide-react-native'
import {
  botCreateOfferAgent,
  type BotCreateOfferAgent
} from '#shared/bots/create/bot-create-offer-view'
import type { BotOfferDestination, BotProposal } from '#shared/bots/create/bot-proposal'
import { botInitial } from '#shared/bots/avatars/bot-avatar-fallback'
import { BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { MobileBotAvatar } from '../../../../bots/avatars/MobileBotAvatar'
import { useBotAgentLabels } from '../../../../bots/core/mobile-bot-sheet-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import { CHAT_CARD_ICON, CHAT_CARD_INSET } from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard, mobileNativeChatSavedForLater } from '../kit/MobileNativeChatCard'
import { mobileNativeChatSessionOptionSay } from '../../input/session-options/native-chat-session-option-copy'
import { mobileBotCreateOfferSay } from './mobile-bot-card-copy'
import { useMobileBotOfferDestinationHostScope } from './mobile-bot-offer-destination-host'

export function MobileBotOfferRunMetadata({
  host,
  agentHostId,
  runs,
  fontScale
}: {
  host?: string
  agentHostId?: string
  runs: BotCreateOfferAgent | null
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const text = [styles.runText, chatMetaType(fontScale)]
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
            <Server size={14} color={colors.textMuted} />
            <Text style={text}>{host}</Text>
          </View>
        ) : null}
        {runs ? (
          <View accessible accessibilityLabel={runs.label} style={styles.runPart}>
            {separator}
            <MobileAgentIcon agentId={runs.agent} hostId={agentHostId} size={14} />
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
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const canAccept = useRouteCapability(BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY)
  const destinationHostId = useMobileBotOfferDestinationHostScope(destination)
  const agentLabel = useBotAgentLabels(destinationHostId)
  const runs = botCreateOfferAgent(
    proposal,
    null,
    { kind: 'ready' },
    agentLabel,
    mobileBotCreateOfferSay(t),
    undefined,
    mobileNativeChatSessionOptionSay(t)
  )
  return (
    <MobileNativeChatCard
      icon={
        <MobileBotAvatar
          avatar={{ kind: 'text', text: botInitial(proposal.name) }}
          size={CHAT_CARD_ICON}
        />
      }
      title={proposal.name}
      text={
        canAccept
          ? t('chat.botCards.offer.respondOnDesktop', 'Open this chat on desktop to respond.')
          : t(
              'chat.botCards.offer.updateAndRespondOnDesktop',
              'Update the proposing server and open this chat on desktop.'
            )
      }
      later={{ label: mobileNativeChatSavedForLater(t, proposal.name) }}
      fontScale={fontScale}
    >
      <View style={styles.onCard}>
        <MobileBotOfferRunMetadata
          host={destination.label}
          agentHostId={destinationHostId}
          runs={runs}
          fontScale={fontScale}
        />
      </View>
    </MobileNativeChatCard>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  onCard: { marginTop: spacing.xs, marginBottom: spacing.xs, paddingHorizontal: CHAT_CARD_INSET },
  clip: { flexShrink: 1, overflow: 'hidden' },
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
