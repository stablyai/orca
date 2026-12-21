import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { dispatchOpener } from './mobile-agent-dispatch-opener'
import { mobileNativeChatWithoutLeadingName } from '../tool-results/mobile-native-chat-step-words'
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
import { MobileAgentMessageSenderMark } from './MobileAgentMessageSenderMark'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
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
import { chatMetaType, chatRowType } from '../messages/mobile-native-chat-message-styles'
import { MobileFoldedMailCard } from './MobileFoldedMailCard'
import { MobileAgentMessageSheetBody } from './MobileAgentMessageSheetBody'
import { mobileAgentMessageSheetTitle } from './mobile-agent-message-sheet-text'
import {
  mobileAgentMessageKind,
  mobileAgentMessageLead,
  mobileAgentMessageUnnamed
} from './mobile-agent-message-row-labels'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

type Sender = AgentMessageSource['senders'][number]

// Mail from or about a worker this chat launched.
const WORKER_HEADINGS: ReadonlySet<string> = new Set([
  'worker',
  'started',
  'reopened-worker',
  'followed-up-worker'
])

type AgentMessageCardProps = {
  message: NativeChatMessage
  from: AgentMessageSource
  fontScale: number
  attachments: React.ReactNode
  onLongPress?: () => void
  status?: React.ReactNode
}

/** A message between agents (a start, a task, a worker's update) as one status row: the sender's agent
 *  mark with its live state, a kind word for a start or a task, the name and the message's first line;
 *  it opens to the sender's link and the whole message. */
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
  const words = mobileAgentMessageLead(heading, t)
  const kind = mobileAgentMessageKind(heading, t)
  // Mail often opens with its own title, which the row already names.
  const preview = useMemo(
    () => mobileNativeChatWithoutLeadingName(agentMessagePreviewLine(text).line, senderName),
    [text, senderName]
  )
  // The sheet's header takes the preview only when the message opens with it as a heading.
  const sheetTitle = useMemo(() => mobileAgentMessageSheetTitle(text, preview), [text, preview])
  const items = message.agentStartItems ?? []
  const merged = message.mergedEvents ?? []
  const canCopy = agentMessageCanCopy(text)
  const several = shown.length > 1
  const openChat = useContext(MobileAgentMessageOpenContext)
  const opensSender =
    !isItemMail && openChat !== undefined && shown.some((each) => agentMessageSenderCanOpen(each))
  // A Started row's sender can be addressed as dispatch:<id>, which the address check refuses; open it by that id.
  const dispatchOpen =
    !isItemMail && !opensSender && !several && sender && dispatchId
      ? dispatchOpener(openChat, dispatchId, senderName)
      : null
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
    opensSender ||
    dispatchOpen !== null ||
    merged.length > 0 ||
    message.blocks.some((block) => block.type === 'image-ref')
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
      icon={
        isItemMail ? (
          <ListTodo size={EVENT_GLYPH_SIZE} color={colors.textMuted} strokeWidth={2} />
        ) : (
          <MobileAgentMessageSenderMark
            agentType={view.agentType}
            sender={sender}
            dispatchId={senderDispatchId}
          />
        )
      }
      // A sender that is still working isn't news on its mail row; the chat keeps one spinner.
      badge={isItemMail || waiting ? null : badge}
      label={`${spokenHead}${waiting ? `, ${t('chat.agentMessage.row.notSentYet', 'not sent yet')}` : ''}${
        preview ? `: ${preview}` : ''
      }`}
      preview={(open) =>
        // The open message shows its first line itself.
        open ? null : preview
      }
      fontScale={fontScale}
      onLongPress={onLongPress}
      sheetTitle={isItemMail ? itemUpdateLabel : senderName}
      sheetSubtitle={sheetTitle ?? undefined}
      details={
        expandable
          ? (close: (after?: () => void) => void) => (
              <MobileAgentMessageSheetBody
                text={text}
                title={sheetTitle}
                senders={
                  several ? (
                    <View style={styles.senders}>
                      {shown.map((each) => (
                        <OpenSender
                          key={each.party.address}
                          from={from}
                          sender={each}
                          unnamed={unnamed}
                          fontScale={fontScale}
                          dispatchId={senderDispatchId}
                          recipient={agentMessageHeadingNamesRecipient(heading)}
                          close={close}
                        />
                      ))}
                    </View>
                  ) : null
                }
                attachments={attachments}
                status={status}
                merged={merged.map((earlier) => {
                  const earlierHeading = earlier.from && agentMessageHeading(earlier.from, earlier)
                  const earlierText = mobileNativeChatDisplayCopyText(earlier)
                  return (
                    <View key={earlier.id} style={styles.mergedEntry}>
                      <View style={styles.mergedMeta}>
                        {earlierHeading && mobileAgentMessageLead(earlierHeading, t) !== words ? (
                          <Text style={[styles.mergedWords, chatRowType(fontScale)]}>
                            {mobileAgentMessageLead(earlierHeading, t, true)}
                          </Text>
                        ) : null}
                        {earlier.agentStartItems?.length ? (
                          <Text style={[styles.mergedWords, chatRowType(fontScale)]}>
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
                canCopy={canCopy}
                opener={
                  opensSender && !several && sender && openChat
                    ? {
                        // The header already names which agent it is.
                        label: WORKER_HEADINGS.has(heading)
                          ? t('chat.agentMessage.openWorker', 'Open worker')
                          : t('chat.agentMessage.openChat', 'Open chat'),
                        open: () => openChat(from, sender)
                      }
                    : dispatchOpen
                      ? {
                          label: t('chat.agentMessage.openWorker', 'Open worker'),
                          open: dispatchOpen
                        }
                      : null
                }
                close={close}
                fontScale={fontScale}
                onLongPress={onLongPress}
              />
            )
          : null
      }
    >
      {isItemMail ? (
        <>
          {itemOwnerName ? (
            <MobileNativeChatEventName>
              {`${t('bots.items.chat.forBotLead', 'For')} ${itemOwnerName}`}
            </MobileNativeChatEventName>
          ) : (
            <MobileNativeChatEventName>{itemUpdateLabel}</MobileNativeChatEventName>
          )}
        </>
      ) : (
        <>
          <MobileNativeChatEventName>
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
          </MobileNativeChatEventName>
          {items.length > 0 ? (
            <>
              {` ${t('chat.agentMessage.row.forItems', 'for')} `}
              {items.map((item) => item.title).join(', ')}
            </>
          ) : null}
        </>
      )}
    </MobileNativeChatEventRow>
  )
  return waiting ? <View style={styles.waiting}>{row}</View> : row
})

type SenderNameProps = { sender: Sender; unnamed: string; dispatchId?: string }
function SenderName({ sender, unnamed, dispatchId }: SenderNameProps) {
  return <>{useMobileAgentMessageName(sender, dispatchId) ?? unnamed}</>
}

/** Opens the sender's chat or terminal, where this phone can open one. */
function OpenSender({
  from,
  sender,
  unnamed,
  fontScale,
  dispatchId,
  recipient = false,
  close
}: {
  from: AgentMessageSource
  sender: Sender
  unnamed: string
  fontScale: number
  dispatchId?: string
  /** The name stands alone for who received it; German says "an Eule". */
  recipient?: boolean
  /** The sheet it sits in, closed before the sender's chat opens. */
  close: (after?: () => void) => void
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
      onPress={() => close(() => open(from, sender))}
      style={({ pressed }) => [styles.named, pressed && pressedStyle]}
    >
      <Text numberOfLines={1} style={[styles.namedText, chatMetaType(fontScale)]}>
        {recipient
          ? t('chat.agentMessage.recipientName', '{{name}}', { name: name ?? unnamed })
          : (name ?? unnamed)}
      </Text>
      <ArrowUpRight size={14 * fontScale} color={colors.textPrimary} />
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  waiting: { opacity: 0.7 },
  mergedEntry: { gap: spacing.xs },
  mergedMeta: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  mergedWords: { color: colors.textMuted, flexShrink: 1 },
  // Its 44 pt links reach up to the row, so they add little height and cover no text.
  senders: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.sm,
    marginTop: -spacing.sm,
    marginBottom: -spacing.sm
  },
  named: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    minWidth: 44,
    minHeight: 44,
    maxWidth: '100%'
  },
  namedText: { flexShrink: 1, color: colors.textPrimary }
}))
