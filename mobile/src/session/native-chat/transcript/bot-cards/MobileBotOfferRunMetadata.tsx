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
import {
  BOT_CARD_AVATAR_SIZE,
  MobileBotCardActions,
  MobileBotCardFrame,
  MobileBotCardMeta
} from './MobileBotCardFrame'
import { MobileNativeChatNoticePill } from '../notices/MobileNativeChatNoticePill'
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
      avatar={
        <MobileBotAvatar
          avatar={{ kind: 'text', text: botInitial(proposal.name) }}
          size={BOT_CARD_AVATAR_SIZE}
        />
      }
      heading={t('chat.botCards.offer.heading', 'New bot')}
      title={proposal.name}
      meta={
        <>
          <MobileBotOfferRunMetadata host={destination.label} runs={runs} fontScale={fontScale} />
          <MobileBotCardMeta fontScale={fontScale} lines={3}>
            {canAccept
              ? t('chat.botCards.offer.respondOnDesktop', 'Open this chat on desktop to respond.')
              : t(
                  'chat.botCards.offer.updateAndRespondOnDesktop',
                  'Update the proposing server and open this chat on desktop.'
                )}
          </MobileBotCardMeta>
        </>
      }
      fontScale={fontScale}
    />
  )
}

export function MobileBotCreateOfferActions({
  teammate,
  dismissed,
  onDismiss,
  showCheckCreation,
  checkCreationDisabled,
  onCheckCreation,
  openActions,
  editDisabled,
  onEdit,
  createDisabled,
  onCreate,
  canOpen,
  openAccessibilityLabel,
  onOpen,
  say
}: {
  teammate: boolean
  dismissed: boolean
  onDismiss: () => void
  showCheckCreation: boolean
  checkCreationDisabled: boolean
  onCheckCreation: () => void
  openActions: 'rename' | 'editAndCreate' | null
  editDisabled: boolean
  onEdit: () => void
  createDisabled: boolean
  onCreate: () => void
  canOpen: boolean
  openAccessibilityLabel: string
  onOpen: () => void
  say: ReturnType<typeof mobileBotCreateOfferSay>
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  if (teammate) {
    return openActions && !dismissed ? (
      <MobileBotCardActions>
        <MobileNativeChatNoticePill
          label={t('chat.botCards.offer.notNow', 'Not now')}
          onPress={onDismiss}
        />
      </MobileBotCardActions>
    ) : null
  }
  if (showCheckCreation) {
    return (
      <MobileBotCardActions>
        <MobileNativeChatNoticePill
          label={t('chat.botCards.offer.recover', 'Check creation')}
          primary
          disabled={checkCreationDisabled}
          onPress={onCheckCreation}
        />
      </MobileBotCardActions>
    )
  }
  if (openActions) {
    return (
      <MobileBotCardActions>
        {openActions === 'rename' ? (
          <MobileNativeChatNoticePill
            label={say('rename')}
            disabled={editDisabled}
            onPress={onEdit}
          />
        ) : (
          <>
            <MobileNativeChatNoticePill
              label={say('edit')}
              disabled={editDisabled}
              onPress={onEdit}
            />
            <MobileNativeChatNoticePill
              label={say('create')}
              primary
              disabled={createDisabled}
              onPress={onCreate}
            />
          </>
        )}
      </MobileBotCardActions>
    )
  }
  if (canOpen) {
    return (
      <MobileBotCardActions>
        <MobileNativeChatNoticePill
          label={say('open')}
          accessibilityLabel={openAccessibilityLabel}
          onPress={onOpen}
        />
      </MobileBotCardActions>
    )
  }
  return null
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

export const offerCardStylesSheet = themedStyleSheet((colors) => ({
  fallback: { color: colors.textMuted },
  metaLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  chevron: { marginLeft: 'auto' },
  details: {
    gap: spacing.xs,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  detail: { color: colors.textPrimary },
  detailLabel: { color: colors.textMuted },
  error: { color: colors.statusRed },
  warning: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm - 2 },
  warningDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.statusAmber },
  warningText: { flex: 1, minWidth: 0 }
}))
