import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { mobileNativeChatWithoutLeadingName } from '../tool-results/mobile-native-chat-step-words'
import { memo, useContext, useMemo } from 'react'
import { View } from 'react-native'
import { ListTodo } from 'lucide-react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  botItemMailOwner,
  isBotItemMailSource,
  resolveBotItemOwnerName
} from '#shared/bots/items/bot-item-owner'
import {
  agentMessageSendersShown,
  type AgentMessageSource
} from '#shared/agent-session/journal/agent-session-message-source'
import {
  agentMessageHeading,
  agentMessagePrimarySender,
  agentMessageCanCopy,
  agentMessageSenderCanOpen,
  agentMessageHeadingNamesRecipient
} from '#shared/agent-session/view/messages/agent-message-presentation'
import {
  foldedMailCard,
  foldedMailSenderLabel
} from '#shared/agent-session/view/messages/folded-mail-card'
import { mailSenderKey } from '#shared/agent-session/view/messages/mail-message-sender'
import { agentMessagePreviewLine } from '#shared/agent-session/view/messages/agent-message-preview-line'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { MobileAgentMessageSenderMark } from './MobileAgentMessageSenderMark'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import {
  MobileAgentMessageOpenContext,
  useMobileAgentMessageBadge,
  useMobileAgentMessageName,
  useMobileAgentMessageView
} from './mobile-agent-message-context'
import {
  MAIL_TILE_LOGO,
  MobileAgentMailRow,
  mobileAgentMailNames,
  useMobileAgentMailSenderNames
} from './MobileAgentMailRow'
import { MobileAgentMessageOpenSender } from './MobileAgentMessageOpenSender'
import { MobileFoldedMailCard } from './MobileFoldedMailCard'
import { MobileMergedAgentMessages } from './MobileMergedAgentMessages'
import { MobileAgentMessageSheetBody } from './MobileAgentMessageSheetBody'
import { mobileAgentMessageSheetTitle } from './mobile-agent-message-sheet-text'
import {
  mobileAgentMessageKind,
  mobileAgentMessageLead,
  mobileAgentMessageUnnamed
} from './mobile-agent-message-row-labels'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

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

/** A message between agents (a start, a task, a worker's update) as a notification row: the sender's
 *  agent mark with its live state, a kind word and the name, the message's first line and its time;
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

type RowWords = { title: string; spoken: string }

function itemMailWords(ownerName: string | null, itemUpdate: string, t: Translate): RowWords {
  if (!ownerName) {
    return { title: itemUpdate, spoken: itemUpdate }
  }
  return {
    title: `${t('bots.items.chat.forBotLead', 'For')} ${ownerName}`,
    spoken: t('bots.items.chat.itemUpdateForBot', 'Item update, for {{name}}', { name: ownerName })
  }
}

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
    merged.length > 0 ||
    message.blocks.some((block) => block.type === 'image-ref')
  const names = useMobileAgentMailSenderNames(shown, unnamed, senderDispatchId)
  const forItems =
    items.length > 0
      ? ` ${t('chat.agentMessage.row.forItems', 'for')} ${items.map((item) => item.title).join(', ')}`
      : ''
  // The title names every sender shown; the spoken label names the first and counts the rest.
  const shownNames = names.length === 0 ? unnamed : mobileAgentMailNames(names, more, t)
  const otherSenders = from.senders.length > 1 ? ` +${from.senders.length - 1}` : ''
  const rowWords = isItemMail
    ? itemMailWords(itemOwnerName, itemUpdateLabel, t)
    : {
        title: `${kind ? `${kind} ` : ''}${shownNames}${forItems}`,
        spoken: `${words} ${senderName}${otherSenders}${forItems}`
      }
  return (
    <MobileAgentMailRow
      testID={waiting ? 'agent-message-card-waiting' : 'agent-message-card'}
      leading={
        isItemMail ? (
          <ListTodo size={MAIL_TILE_LOGO} color={colors.textSecondary} strokeWidth={2} />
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
      title={rowWords.title}
      preview={preview}
      timestamp={message.timestamp}
      waiting={waiting}
      label={`${rowWords.spoken}${waiting ? `, ${t('chat.agentMessage.row.notSentYet', 'not sent yet')}` : ''}${
        preview ? `: ${preview}` : ''
      }`}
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
                        <MobileAgentMessageOpenSender
                          key={mailSenderKey(each)}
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
                merged={
                  <MobileMergedAgentMessages
                    merged={merged}
                    newerLead={words}
                    prose={prose}
                    fontScale={fontScale}
                    onLongPress={onLongPress}
                  />
                }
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
                    : null
                }
                close={close}
                fontScale={fontScale}
                onLongPress={onLongPress}
              />
            )
          : null
      }
    />
  )
})

const stylesSheet = themedStyleSheet(() => ({
  // Its 44 pt links reach up to the row, so they add little height and cover no text.
  senders: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: spacing.sm,
    marginTop: -spacing.sm,
    marginBottom: -spacing.sm
  }
}))
