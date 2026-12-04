import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { Fragment, memo, useContext, useMemo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ArrowUpRight, ListTodo } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  botItemMailOwner,
  isBotItemMailSource,
  resolveBotItemOwnerName
} from '../../../../../../src/shared/bots/bot-item-owner'
import {
  agentMessageSendersShown,
  type AgentMessageSource
} from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  agentMessageHeading,
  agentMessagePrimarySender,
  agentMessageCanCopy,
  agentMessageSenderCanOpen,
  agentMessageHeadingNamesRecipient
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  foldedMailCard,
  foldedMailSenderLabel
} from '../../../../../../src/shared/agent-session/view/messages/folded-mail-card'
import { agentMessagePreviewLine } from '../../../../../../src/shared/agent-session/view/messages/agent-message-preview-line'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { MobileNativeChatMessageTime } from '../messages/MobileNativeChatMessageTime'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import { MobileAgentMessageSenderMark } from './MobileAgentMessageSenderMark'
import { MobileSourceCopyButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import {
  MobileAgentMessageOpenContext,
  useMobileAgentMessageBadge,
  useMobileAgentMessageName,
  useMobileAgentMessageView
} from './mobile-agent-message-context'
import {
  MobileNativeChatEventName,
  MobileNativeChatEventRow
} from '../messages/MobileNativeChatEventRow'
import { MobileFoldedMailCard } from './MobileFoldedMailCard'
import {
  mobileAgentMessageKind,
  mobileAgentMessageLead,
  mobileAgentMessageUnnamed
} from './mobile-agent-message-row-labels'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  mobileBotRequestHandoffMeaning,
  mobileBotRequestKind,
  mobileBotRequestLead,
  mobileBotRequestNotesHidden,
  useMobileBotRequestMail
} from './use-mobile-bot-request-mail'

type Sender = AgentMessageSource['senders'][number]

type AgentMessageCardProps = {
  message: NativeChatMessage
  from: AgentMessageSource
  fontScale: number
  attachments: React.ReactNode
  onLongPress?: () => void
  status?: React.ReactNode
}

/** A message between agents (a start, a task, a worker's update) as one status row: the sender's agent
 *  mark with its live state, a kind word for a start or a task, the name, the message's first line, the
 *  open icon, and the whole message opening below. */
export const MobileNativeChatAgentMessageCard = memo(function MobileNativeChatAgentMessageCard(
  props: AgentMessageCardProps
) {
  const t = useMobileTranslation()
  const folded = useMemo(
    () => foldedMailCard(props.message.blocks, props.from, props.message.shortened),
    [props.message.blocks, props.from, props.message.shortened]
  )
  if (folded) {
    const heading = agentMessageHeading(props.from, props.message)
    return (
      <MobileFoldedMailCard
        message={props.message}
        from={props.from}
        folded={folded}
        lead={mobileAgentMessageLead(heading, t)}
        unnamed={mobileAgentMessageUnnamed(heading, t)}
        fontScale={props.fontScale}
        onLongPress={props.onLongPress}
        status={props.status}
      />
    )
  }
  return <MobileSingleAgentMessageCard {...props} />
})

const MobileSingleAgentMessageCard = memo(function MobileSingleAgentMessageCard({
  message,
  from,
  fontScale,
  attachments,
  onLongPress,
  status
}: AgentMessageCardProps) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const prose = useNativeChatProseText(fontScale)
  // A sender's status change redraws the row; the body's text and first line are read once per body.
  const text = useMemo(() => mobileNativeChatDisplayCopyText(message), [message])
  // A verified question or handoff shows without Orca's notes; Copy keeps the whole text.
  const request = useMobileBotRequestMail(message, from)
  const visibleText = request?.text ?? text
  const sender = agentMessagePrimarySender(from)
  const dispatchId = message.agentStartDispatchId
  const { shown, more } = agentMessageSendersShown(from)
  // Mail from several senders resolves each by its own address, as the sender names do.
  const senderDispatchId = shown.length > 1 ? undefined : dispatchId
  const isItemMail = isBotItemMailSource(from)
  const itemOwnerName = resolveBotItemOwnerName(botItemMailOwner(from))
  const itemUpdateLabel = t('bots.items.chat.itemUpdate', 'Item update')
  const heading = agentMessageHeading(from, message)
  const unnamed = mobileAgentMessageUnnamed(heading, t)
  const resolvedSenderName = useMobileAgentMessageName(sender, senderDispatchId)
  const senderName = foldedMailSenderLabel(sender, resolvedSenderName, unnamed)
  const view = useMobileAgentMessageView(sender, dispatchId)
  const words = request
    ? mobileBotRequestLead(request.purpose, t)
    : mobileAgentMessageLead(heading, t)
  const kind = request
    ? mobileBotRequestKind(request.purpose, t)
    : mobileAgentMessageKind(heading, t)
  const preview = useMemo(() => agentMessagePreviewLine(visibleText).line, [visibleText])
  const items = message.agentStartItems ?? []
  const merged = message.mergedEvents ?? []
  const canCopy = agentMessageCanCopy(text)
  // Mail from several senders opens each from its details.
  const several = shown.length > 1
  // Not taken by the agent yet: dimmed, with no time, until its delivered row replaces it in place.
  const waiting = message.queued === true
  const badge = useMobileAgentMessageBadge(
    waiting || several || isItemMail ? undefined : sender,
    view.dot,
    message
  )
  // A row with details is a button VoiceOver names by its label, which says a waiting one is not sent yet.
  const expandable =
    waiting ||
    canCopy ||
    several ||
    merged.length > 0 ||
    message.blocks.some((block) => block.type === 'image-ref')
  const openSender =
    !isItemMail && sender && !several ? (
      <OpenSender from={from} sender={sender} unnamed={unnamed} dispatchId={senderDispatchId} />
    ) : null
  const spokenHead = isItemMail
    ? itemOwnerName
      ? t('bots.items.chat.itemUpdateForBot', 'Item update, for {{name}}', { name: itemOwnerName })
      : itemUpdateLabel
    : `${words} ${senderName}${from.senders.length > 1 ? ` +${from.senders.length - 1}` : ''}${
        items.length > 0
          ? ` ${t('chat.agentMessage.row.forItems', 'for')} ${items.map((item) => item.title).join(', ')}`
          : ''
      }`
  const row = (
    <MobileNativeChatEventRow
      testID={waiting ? 'agent-message-card-waiting' : 'agent-message-card'}
      // The first line wraps once beside the open button, chevron and time.
      wordsLines={2}
      icon={
        isItemMail ? (
          <ListTodo size={14} color={colors.textMuted} strokeWidth={2} />
        ) : (
          <MobileAgentMessageSenderMark agentType={view.agentType} sender={sender} />
        )
      }
      badge={
        isItemMail || waiting
          ? null
          : badge === undefined && view.dot === 'working'
            ? 'running'
            : badge
      }
      label={`${spokenHead}${waiting ? `, ${t('chat.agentMessage.row.notSentYet', 'not sent yet')}` : ''}${
        preview ? `: ${preview}` : ''
      }`}
      action={openSender}
      timestamp={waiting ? null : message.timestamp}
      disclosureKey={`agent-message:${message.queuedMessageId ?? message.id}`}
      fontScale={fontScale}
      onLongPress={onLongPress}
      details={
        expandable ? (
          <>
            {several ? (
              <View style={styles.senders}>
                {shown.map((each) => (
                  <OpenSender
                    key={each.party.address}
                    from={from}
                    sender={each}
                    unnamed={unnamed}
                    named
                    recipient={agentMessageHeadingNamesRecipient(heading)}
                  />
                ))}
              </View>
            ) : null}
            {attachments}
            <MobileNativeChatMarkdown
              content={visibleText}
              rangeSelectable
              {...prose}
              onLongPress={onLongPress}
            />
            {request?.purpose === 'handoff' ? (
              <Text style={[styles.note, scaledType(typography.metaSize, fontScale)]}>
                {mobileBotRequestHandoffMeaning(t)}
              </Text>
            ) : null}
            {request ? (
              <Text style={[styles.note, scaledType(typography.metaSize, fontScale)]}>
                {mobileBotRequestNotesHidden(t)}
              </Text>
            ) : null}
            {status}
            {merged.map((earlier) => {
              const earlierHeading = earlier.from && agentMessageHeading(earlier.from, earlier)
              const earlierText = mobileNativeChatDisplayCopyText(earlier)
              return (
                <View key={earlier.id} style={styles.mergedEntry}>
                  <View style={styles.mergedMeta}>
                    {earlierHeading && mobileAgentMessageLead(earlierHeading, t) !== words ? (
                      <Text style={styles.mergedWords}>
                        {mobileAgentMessageLead(earlierHeading, t, true)}
                      </Text>
                    ) : null}
                    {earlier.agentStartItems?.length ? (
                      <Text style={styles.mergedWords}>
                        {`${t('chat.agentMessage.row.forItems', 'for')} ${earlier.agentStartItems
                          .map((item) => item.title)
                          .join(', ')}`}
                      </Text>
                    ) : null}
                    <MobileNativeChatMessageTime
                      timestamp={earlier.timestamp}
                      fontScale={fontScale}
                    />
                  </View>
                  {earlierText.trim() ? (
                    <MobileNativeChatMarkdown
                      content={earlierText}
                      rangeSelectable
                      {...prose}
                      onLongPress={onLongPress}
                    />
                  ) : null}
                </View>
              )
            })}
            {canCopy ? (
              <View style={styles.copy}>
                <MobileSourceCopyButton
                  text={text}
                  accessibilityLabel={t('chat.message.copyMessage', 'Copy message')}
                />
              </View>
            ) : null}
          </>
        ) : null
      }
    >
      {(open) =>
        isItemMail ? (
          <>
            {itemOwnerName ? (
              <>
                {`${t('bots.items.chat.forBotLead', 'For')} `}
                <MobileNativeChatEventName>{itemOwnerName}</MobileNativeChatEventName>
              </>
            ) : (
              <MobileNativeChatEventName>{itemUpdateLabel}</MobileNativeChatEventName>
            )}
            {/* The open message shows its first line itself. */}
            {preview && !open ? ` ${preview}` : null}
          </>
        ) : (
          <>
            {kind ? `${kind} ` : null}
            {shown.length === 0
              ? unnamed
              : shown.map((shownSender, index) => (
                  <Fragment key={shownSender.party.address}>
                    {index > 0 ? ', ' : null}
                    <SenderName
                      sender={shownSender}
                      unnamed={unnamed}
                      dispatchId={senderDispatchId}
                    />
                  </Fragment>
                ))}
            {more > 0 ? ` +${more}` : null}
            {items.length > 0 ? (
              <>
                {` ${t('chat.agentMessage.row.forItems', 'for')} `}
                <MobileNativeChatEventName>
                  {items.map((item) => item.title).join(', ')}
                </MobileNativeChatEventName>
              </>
            ) : null}
            {/* The open message shows its first line itself. */}
            {preview && !open ? ` ${preview}` : null}
          </>
        )
      }
    </MobileNativeChatEventRow>
  )
  return waiting ? <View style={styles.waiting}>{row}</View> : row
})

type SenderNameProps = { sender: Sender; unnamed: string; dispatchId?: string }
function SenderName({ sender, unnamed, dispatchId }: SenderNameProps) {
  return (
    <MobileNativeChatEventName>
      {useMobileAgentMessageName(sender, dispatchId) ?? unnamed}
    </MobileNativeChatEventName>
  )
}

/** Opens the sender's chat or terminal, where this phone can open one. */
function OpenSender({
  from,
  sender,
  unnamed,
  dispatchId,
  named = false,
  recipient = false
}: {
  from: AgentMessageSource
  sender: Sender
  unnamed: string
  dispatchId?: string
  /** Its name beside the icon, for mail from several senders. */
  named?: boolean
  /** The name stands alone for who received it; German says "an Eule". */
  recipient?: boolean
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const open = useContext(MobileAgentMessageOpenContext)
  const name = useMobileAgentMessageName(sender, dispatchId)
  if (!open || !agentMessageSenderCanOpen(sender)) {
    return null
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('chat.agentMessage.open', 'Open {{name}}', {
        name: name ?? t('session.agentMessageAttribution.unnamedSender', 'an agent')
      })}
      hitSlop={named ? 8 : 12}
      onPress={() => open(from, sender)}
      style={({ pressed }) => [named && styles.named, pressed && pressedStyle]}
    >
      {named ? (
        <Text numberOfLines={1} style={styles.namedText}>
          {recipient
            ? t('chat.agentMessage.recipientName', '{{name}}', { name: name ?? unnamed })
            : (name ?? unnamed)}
        </Text>
      ) : null}
      <ArrowUpRight size={14} color={named ? colors.textPrimary : colors.textMuted} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  copy: { alignSelf: 'flex-start' },
  note: { color: colors.textMuted },
  waiting: { opacity: 0.7 },
  mergedEntry: { gap: spacing.xs },
  mergedMeta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  mergedWords: { color: colors.textMuted, fontSize: typography.metaSize, flexShrink: 1 },
  senders: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  named: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs, maxWidth: '100%' },
  namedText: { flexShrink: 1, color: colors.textPrimary, fontSize: typography.metaSize }
}))
