import { MobileBotAvatar } from '../../../../bots/avatars/MobileBotAvatar'
import { useMobileAgentMessageBotAvatar } from './mobile-agent-message-bot-avatar'
import { memo, useContext, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Bot, ChevronRight, Terminal } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type {
  AgentMessageSender,
  AgentMessageSource
} from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  agentMessageCanCopy,
  agentMessageSenderCanOpen
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  foldedMailSenderLabel,
  isSelfNamedScriptSender,
  type FoldedMailCardModel,
  type FoldedMailItem
} from '../../../../../../src/shared/agent-session/view/messages/folded-mail-card'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { MobileAgentMessageOpenSender } from './MobileAgentMessageOpenSender'
import { MobileMergedAgentMessages } from './MobileMergedAgentMessages'
import { MobileSourceCopyButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing } from '../../../../theme/mobile-theme'
import {
  chatMetaType,
  chatRowType,
  TRANSCRIPT_CHEVRON_SIZE
} from '../messages/mobile-native-chat-message-styles'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  MobileAgentMessageOpenContext,
  useMobileAgentMessageBadge,
  useMobileAgentMessageName,
  useMobileAgentMessageView
} from './mobile-agent-message-context'
import {
  MAIL_TILE_AVATAR,
  MAIL_TILE_LOGO,
  MobileAgentMailRow,
  mobileAgentMailNames,
  useMobileAgentMailSenderNames
} from './MobileAgentMailRow'

type MobileFoldedMailCardProps = {
  message: NativeChatMessage
  from: AgentMessageSource
  folded: FoldedMailCardModel
  lead: string
  unnamed: string
  fontScale: number
  onLongPress?: () => void
  status?: React.ReactNode
}

/** Folded orchestration mail burst on mobile: one notification row with the latest sender's icon and
 *  the count on it, the sender names, then the first subject "and N more".
 *  Opened, each message renders its own row with sender icon, type badge and subject. */
export const MobileFoldedMailCard = memo(function MobileFoldedMailCard({
  message,
  from,
  folded,
  lead: words,
  unnamed,
  fontScale,
  onLongPress,
  status
}: MobileFoldedMailCardProps) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const prose = useNativeChatProseText(fontScale)
  const waiting = message.queued === true
  const sender = folded.singleSender && !waiting ? folded.shownSenders[0] : undefined
  const dispatch = sender ? message.agentStartDispatchId : undefined
  const view = useMobileAgentMessageView(sender, dispatch)
  const badge = useMobileAgentMessageBadge(sender, view.dot, message)
  const text = useMemo(() => mobileNativeChatDisplayCopyText(message), [message])
  const canCopy = agentMessageCanCopy(text)
  const countLabel = t('chat.agentMessage.foldedCount', '{{count}} messages', {
    count: folded.messageCount
  })
  const names = useMobileAgentMailSenderNames(folded.shownSenders, unnamed)
  const title = mobileAgentMailNames(names, folded.overflowSenderCount, t)
  const spokenNames = names
    .join(', ')
    .concat(folded.overflowSenderCount > 0 ? ` +${folded.overflowSenderCount}` : '')
  const subjects = folded.firstSubject
    ? t('chat.agentMessage.foldedSinglePreview', '{{subject}}, and {{more}} more', {
        subject: folded.firstSubject,
        more: folded.moreMessageCount
      })
    : ''

  return (
    <MobileAgentMailRow
      testID={waiting ? 'agent-message-card-waiting' : 'agent-message-card'}
      badge={badge}
      countLabel={subjects ? countLabel : undefined}
      leading={
        <MobileFoldedSenderGlyph
          sender={folded.items.at(-1)?.sender ?? folded.shownSenders[0]!}
          size={MAIL_TILE_LOGO}
          avatarSize={MAIL_TILE_AVATAR}
        />
      }
      title={title}
      preview={subjects || countLabel}
      timestamp={message.timestamp}
      waiting={waiting}
      label={`${words} ${spokenNames}${subjects ? `: ${subjects}` : ''}, ${countLabel}${
        waiting ? `, ${t('chat.agentMessage.row.notSentYet', 'not sent yet')}` : ''
      }`}
      fontScale={fontScale}
      sheetTitle={spokenNames}
      sheetSubtitle={countLabel}
      onLongPress={onLongPress}
      details={(close) => (
        <View style={styles.list}>
          {folded.items.map((item) => (
            <MobileFoldedMailItemRow
              key={item.messageId}
              from={from}
              item={item}
              unnamed={unnamed}
              prose={prose}
              fontScale={fontScale}
              close={close}
              onLongPress={onLongPress}
            />
          ))}
          {!folded.hasSubjects ? (
            <MobileNativeChatMarkdown
              content={text}
              rangeSelectable
              {...prose}
              onLongPress={onLongPress}
            />
          ) : null}
          {status}
          <MobileMergedAgentMessages
            merged={message.mergedEvents ?? []}
            newerLead={words}
            prose={prose}
            fontScale={fontScale}
            onLongPress={onLongPress}
          />
          {canCopy ? (
            <View style={styles.copy}>
              <MobileSourceCopyButton
                chatAction
                text={text}
                accessibilityLabel={t('chat.message.copyMessage', 'Copy message')}
              />
            </View>
          ) : null}
        </View>
      )}
    />
  )
})

function MobileFoldedSenderGlyph({
  sender,
  size,
  avatarSize = size
}: {
  sender: AgentMessageSender
  size: number
  avatarSize?: number
}) {
  const colors = useMobileColors()
  const avatar = useMobileAgentMessageBotAvatar(sender)
  const view = useMobileAgentMessageView(avatar ? undefined : sender)
  if (avatar) {
    return <MobileBotAvatar avatar={avatar} size={avatarSize} />
  }
  if (view.agentType) {
    return <MobileAgentIcon agentId={view.agentType} size={size} />
  }
  if (isSelfNamedScriptSender(sender)) {
    return <Terminal size={Math.max(10, size - 2)} color={colors.textMuted} strokeWidth={2} />
  }
  return <Bot size={size} color={colors.textMuted} strokeWidth={2} />
}

function MobileFoldedMailItemRow({
  from,
  item,
  unnamed,
  prose,
  fontScale,
  close,
  onLongPress
}: {
  from: AgentMessageSource
  item: FoldedMailItem
  unnamed: string
  prose: ReturnType<typeof useNativeChatProseText>
  fontScale: number
  close: (after?: () => void) => void
  onLongPress?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const openSender = useContext(MobileAgentMessageOpenContext)
  const resolved = useMobileAgentMessageName(item.sender)
  const label = foldedMailSenderLabel(item.sender, resolved, unnamed)
  const [bodyOpen, setBodyOpen] = useState(false)
  const hasBody = item.body.length > 0
  const canOpen = Boolean(openSender && agentMessageSenderCanOpen(item.sender))
  // Scripts and Orca's own senders have a plain address: nothing to open.
  const { terminalHandle, orcaSessionId } = item.sender.party

  const rowContent = (
    <View style={styles.itemRow}>
      <View style={styles.itemIcon}>
        <MobileFoldedSenderGlyph sender={item.sender} size={MAIL_TILE_LOGO} />
      </View>
      {canOpen && !hasBody ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => close(() => openSender?.(from, item.sender))}
          style={({ pressed }) => pressed && pressedStyle}
        >
          <Text numberOfLines={1} style={[styles.itemSender, chatRowType(fontScale)]}>
            {label}
          </Text>
        </Pressable>
      ) : (
        <Text numberOfLines={1} style={[styles.itemSender, chatRowType(fontScale)]}>
          {label}
        </Text>
      )}
      {item.typeLabel ? (
        <View style={styles.typePill}>
          <Text style={[styles.typePillText, chatMetaType(fontScale)]}>{item.typeLabel}</Text>
        </View>
      ) : null}
      {item.subject ? (
        <Text numberOfLines={1} style={[styles.itemSubject, chatRowType(fontScale)]}>
          {item.subject}
        </Text>
      ) : null}
      {hasBody ? (
        <View style={bodyOpen ? styles.chevronOpen : undefined}>
          <ChevronRight
            size={TRANSCRIPT_CHEVRON_SIZE * fontScale}
            color={colors.textMuted}
            strokeWidth={2}
          />
        </View>
      ) : null}
    </View>
  )

  return (
    <View style={styles.itemContainer}>
      {hasBody ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: bodyOpen }}
          onPress={() => setBodyOpen((current) => !current)}
          onLongPress={onLongPress}
          style={({ pressed }) => [pressed && pressedStyle]}
        >
          {rowContent}
        </Pressable>
      ) : (
        rowContent
      )}
      {hasBody && bodyOpen ? (
        <View style={styles.itemBody}>
          <MobileNativeChatMarkdown
            content={item.body}
            rangeSelectable
            {...prose}
            onLongPress={onLongPress}
          />
          {/* The row's own tap opens and closes the message, so the sender's link sits under it. */}
          {terminalHandle || orcaSessionId ? (
            <View style={styles.itemOpenSender}>
              <MobileAgentMessageOpenSender
                from={from}
                sender={item.sender}
                unnamed={unnamed}
                fontScale={fontScale}
                close={close}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  list: { gap: spacing.xs },
  copy: { alignSelf: 'flex-start', marginTop: spacing.xs },
  itemContainer: { gap: spacing.xxs },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 22
  },
  itemIcon: {
    width: MAIL_TILE_LOGO,
    height: MAIL_TILE_LOGO,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  itemSender: {
    fontWeight: '600',
    color: colors.textPrimary,
    flexShrink: 0
  },
  typePill: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: radii.mark,
    backgroundColor: colors.translucentFill,
    flexShrink: 0
  },
  typePillText: {
    color: colors.textSecondary
  },
  itemSubject: {
    flex: 1,
    minWidth: 0,
    color: colors.textMuted
  },
  chevronOpen: {
    transform: [{ rotate: '90deg' }]
  },
  itemOpenSender: { flexDirection: 'row' },
  itemBody: {
    marginLeft: MAIL_TILE_LOGO + spacing.xsm,
    paddingTop: spacing.xxs
  }
}))
