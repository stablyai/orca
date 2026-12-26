import { Text, View } from 'react-native'
import { Folder, Server } from 'lucide-react-native'
import {
  botCreateOfferAgent,
  type BotCreateOfferAgent
} from '../../../../../../src/shared/bots/create/bot-create-offer-view'
import type {
  BotOfferDestination,
  BotProposal
} from '../../../../../../src/shared/bots/create/bot-proposal'
import { botInitial } from '../../../../../../src/shared/bots/avatars/bot-avatar-fallback'
import { BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY } from '../../../../../../src/shared/bot-runtime-capabilities'
import { MobileBotAvatar } from '../../../../bots/avatars/MobileBotAvatar'
import { botAgentLabel } from '../../../../bots/core/mobile-bot-sheet-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import { CHAT_CARD_ICON, CHAT_CARD_INSET } from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard, mobileNativeChatSavedForLater } from '../kit/MobileNativeChatCard'
import { mobilePermissionModeCopy } from '../../../../bots/settings/mobile-permission-mode-copy'
import { permissionChoiceLeading } from '../../input/session-options/mobile-native-chat-permission-mode-icons'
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
            <MobileAgentIcon agentId={runs.agent} size={14} />
            <Text style={text}>{runs.text}</Text>
          </View>
        ) : null}
      </View>
    </View>
  ) : null
}

/** What the new bot may do and its project: on the card's face, as its Create button is. */
export function MobileBotOfferAccess({
  proposal: { agent, permissionMode, project },
  fontScale,
  onCard = false
}: {
  proposal: Pick<BotProposal, 'agent' | 'permissionMode' | 'project'>
  fontScale: number
  onCard?: boolean
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  if (!permissionMode && !project) {
    return null
  }
  const text = [styles.runText, chatMetaType(fontScale)]
  const mode = permissionMode ? mobilePermissionModeCopy(agent ?? '', permissionMode, t) : null
  const full = permissionMode === 'full-access'
  return (
    <View style={[styles.access, onCard && styles.onCard]}>
      {mode && permissionMode ? (
        <View style={styles.runPart}>
          {permissionChoiceLeading(colors, permissionMode, 14)}
          <Text style={[text, full && styles.full]}>{mode.label}</Text>
        </View>
      ) : null}
      {mode && full ? <Text style={[text, styles.full]}>{mode.description}</Text> : null}
      {project ? (
        <View
          accessible
          accessibilityLabel={`${t('hostScreen.workspaceOptionControls.project', 'Project')}: ${project.name}`}
          style={styles.runPart}
        >
          <Folder size={14} color={colors.textMuted} style={styles.projectIcon} />
          <Text style={text} numberOfLines={1}>
            {project.name}
          </Text>
        </View>
      ) : null}
    </View>
  )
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
        <MobileBotOfferRunMetadata host={destination.label} runs={runs} fontScale={fontScale} />
      </View>
    </MobileNativeChatCard>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  onCard: { marginTop: spacing.xs, marginBottom: spacing.xs, paddingHorizontal: CHAT_CARD_INSET },
  access: { gap: spacing.xxs },
  projectIcon: { flexShrink: 0 },
  full: { color: colors.statusAmberText },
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
