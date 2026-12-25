import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { useMobileAgentMessageBotAvatar } from './mobile-agent-message-bot-avatar'
import { Fragment, memo, useContext, useMemo, useState } from 'react'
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
import { MobileSourceCopyButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, typography, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  MobileAgentMessageOpenContext,
  useMobileAgentMessageBadge,
  useMobileAgentMessageName,
  useMobileAgentMessageView
} from './mobile-agent-message-context'
import {
  EVENT_GLYPH_SIZE,
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from '../messages/MobileNativeChatEventRow'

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

/** Folded orchestration mail burst on mobile: the latest sender's icon, sender names, then
 *  "N messages" (after the first subject + "and N more" for a single sender).
 *  Expanded, each message renders its own row with sender icon, type badge and subject. */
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
  const singleSenderPreview =
    folded.singleSender && folded.firstSubject
      ? t('chat.agentMessage.foldedSinglePreview', '{{subject}}, and {{more}} more', {
          subject: folded.firstSubject,
          more: folded.moreMessageCount
        })
      : ''
  const spokenNames = folded.shownSenders
    .map((sender) => foldedMailSenderLabel(sender, sender.name, unnamed))
    .join(', ')
    .concat(folded.overflowSenderCount > 0 ? ` +${folded.overflowSenderCount}` : '')

  const row = (
    <MobileNativeChatEventRow
      testID={waiting ? 'agent-message-card-waiting' : 'agent-message-card'}
      badge={badge}
      icon={
        <MobileFoldedSenderGlyph
          sender={folded.items.at(-1)?.sender ?? folded.shownSenders[0]!}
          size={EVENT_GLYPH_SIZE}
        />
      }
      label={`${words} ${spokenNames}${singleSenderPreview ? `: ${singleSenderPreview}` : ''}, ${countLabel}${
        waiting ? `, ${t('chat.agentMessage.row.notSentYet', 'not sent yet')}` : ''
      }`}
      timestamp={waiting ? null : message.timestamp}
      fontScale={fontScale}
      sheetTitle={spokenNames}
      sheetSubtitle={countLabel}
      onLongPress={onLongPress}
      preview={(open) => [open ? '' : singleSenderPreview, countLabel].filter(Boolean).join(' · ')}
      details={
        <View style={styles.list}>
          {folded.items.map((item) => (
            <MobileFoldedMailItemRow
              key={item.messageId}
              from={from}
              item={item}
              unnamed={unnamed}
              prose={prose}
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
      }
    >
      {folded.shownSenders.map((sender, index) => (
        <Fragment key={sender.party.address}>
          {index > 0 ? ', ' : null}
          <MobileFoldedSenderName sender={sender} unnamed={unnamed} />
        </Fragment>
      ))}
      {folded.overflowSenderCount > 0 ? ` +${folded.overflowSenderCount}` : null}
    </MobileNativeChatEventRow>
  )
  return waiting ? <View style={styles.waiting}>{row}</View> : row
})

function MobileFoldedSenderGlyph({ sender, size }: { sender: AgentMessageSender; size: number }) {
  const colors = useMobileColors()
  const avatar = useMobileAgentMessageBotAvatar(sender)
  const view = useMobileAgentMessageView(avatar ? undefined : sender)
  if (avatar) {
    return <MobileBotAvatar avatar={avatar} size={size} />
  }
  if (view.agentType) {
    return <MobileAgentIcon agentId={view.agentType} size={size} />
  }
  if (isSelfNamedScriptSender(sender)) {
    return <Terminal size={Math.max(10, size - 2)} color={colors.textMuted} strokeWidth={2} />
  }
  return <Bot size={size} color={colors.textMuted} strokeWidth={2} />
}

function MobileFoldedSenderName({
  sender,
  unnamed
}: {
  sender: AgentMessageSender
  unnamed: string
}) {
  const resolved = useMobileAgentMessageName(sender)
  return (
    <MobileNativeChatEventName>
      {foldedMailSenderLabel(sender, resolved, unnamed)}
    </MobileNativeChatEventName>
  )
}

function MobileFoldedMailItemRow({
  from,
  item,
  unnamed,
  prose,
  onLongPress
}: {
  from: AgentMessageSource
  item: FoldedMailItem
  unnamed: string
  prose: ReturnType<typeof useNativeChatProseText>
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

  const rowContent = (
    <View style={styles.itemRow}>
      <View style={styles.itemIcon}>
        <MobileFoldedSenderGlyph sender={item.sender} size={13} />
      </View>
      {canOpen && !hasBody ? (
        <Pressable onPress={() => openSender?.(from, item.sender)}>
          <Text numberOfLines={1} style={styles.itemSender}>
            {label}
          </Text>
        </Pressable>
      ) : (
        <Text numberOfLines={1} style={styles.itemSender}>
          {label}
        </Text>
      )}
      {item.typeLabel ? (
        <View style={styles.typePill}>
          <Text style={styles.typePillText}>{item.typeLabel}</Text>
        </View>
      ) : null}
      {item.subject ? (
        <Text numberOfLines={1} style={styles.itemSubject}>
          {item.subject}
        </Text>
      ) : null}
      {hasBody ? (
        <View style={bodyOpen ? styles.chevronOpen : undefined}>
          <ChevronRight size={12} color={colors.textMuted} strokeWidth={2} />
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
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  waiting: { opacity: 0.7 },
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
    width: 14,
    height: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  itemSender: {
    fontSize: typography.metaSize,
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
    fontSize: type.badge.fontSize,
    color: colors.textMuted
  },
  itemSubject: {
    flex: 1,
    minWidth: 0,
    fontSize: typography.metaSize,
    color: colors.textMuted
  },
  chevronOpen: {
    transform: [{ rotate: '90deg' }]
  },
  itemBody: {
    marginLeft: 20,
    paddingTop: spacing.xxs
  }
}))
