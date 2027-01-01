// Item changes in a bot chat. A question waiting on the owner is a card; one item's change is a line with
// where it ended; several are "3 items added", opening the list. The owner's comments are quoted under
// their item, since they are the owner's own words.
import { useContext } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight, ListTodo } from 'lucide-react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { isNativeChatOrcaCard } from '#shared/native-chat/native-chat-orca-card'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { isBotItemMail } from '#shared/bots/items/bot-item-note-runs'
import type { BotItemNoteView } from '#shared/bots/items/bot-item-note'
import { BotChatOpenContext, BotItemOpenContext } from '../../../../bots/items/bot-item-open'
import { MobileBotItemCommentImages } from '../../../../bots/items/MobileBotItemCommentAttachments'
import { MobileBotItemStatusIcon } from '../../../../bots/items/MobileBotItemStatusIcon'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { chatReadingSize } from '../../../../theme/chat-reading-size'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  MobileNativeChatDetailsSheet,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { Prose } from '../message-content/MobileNativeChatProse'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import { useMobileNativeChatRowVisible } from '../viewport/mobile-native-chat-row-visibility'
import { MobileNativeChatBotItemAskRow } from './MobileNativeChatBotItemAskRow'
import { MobileNativeChatBotItemList } from './MobileNativeChatBotItemList'
import {
  botItemsCardChat,
  botItemsCardOthers,
  botItemsCardRows,
  botItemsCardState,
  botItemsCardSummary,
  botItemsCardWaits,
  type BotItemsCardChat,
  type BotItemsCardComment,
  type BotItemsCardRow
} from './mobile-native-chat-bot-items-card'
import { mobileNativeChatBotItemNoteStyles as stylesSheet } from './mobile-native-chat-bot-item-note-styles'
import { chatMetaType, TRANSCRIPT_CHEVRON_SIZE } from './mobile-native-chat-message-styles'

/** The owner's comment reads a step below the chat's body text, quoted under its item. */
const quoteScale = (): number => 15 / chatReadingSize().body

function CommentQuote({
  comment,
  rowId,
  fontScale
}: {
  comment: BotItemsCardComment
  rowId: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const { imageSource } = useContext(MobileNativeChatRowOverlaysContext)
  const images = comment.images?.length ? comment.images : null
  const visible = useMobileNativeChatRowVisible(images ? rowId : null)
  // The comment's images go with its mail, so the [Image #N] its send wrote go, as on desktop.
  const text = stripSentImagePromptMarkers(comment.text, comment.images?.length ?? 0)
  return (
    <View style={styles.quote}>
      {images ? (
        <MobileBotItemCommentImages
          images={images}
          source={imageSource ?? null}
          inChat
          visible={visible}
        />
      ) : null}
      {text.trim() ? (
        <Prose
          block={{ type: 'text', text }}
          text={text}
          userMessage
          fontScale={fontScale * quoteScale()}
        />
      ) : null}
    </View>
  )
}

/** One item: its state's mark, its title, and where it ended up. */
function ItemLine({
  row,
  note,
  rowId,
  fontScale,
  omitChat,
  quietCompletion = false
}: {
  row: BotItemsCardRow
  note: BotItemNoteView
  rowId: string
  fontScale: number
  omitChat: boolean
  quietCompletion?: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const open = useContext(BotItemOpenContext)
  const isReceipt = quietCompletion && row.item.status === 'done'
  return (
    <View>
      <MobileNativeChatNotificationRow
        leading={<MobileBotItemStatusIcon status={row.item.status} size={NOTIFICATION_MARK - 2} />}
        title={row.item.title}
        preview={botItemsCardState(row, note, t, { omitChat }).text}
        trailing={isReceipt && open ? t('chat.question.openInItems', 'Open in Items') : undefined}
        onPress={open ? () => open(row.item.uid) : undefined}
        fontScale={fontScale}
        testID={isReceipt ? 'bot-item-chat-completion-receipt' : undefined}
      />
      {row.comments.map((comment) => (
        <CommentQuote key={comment.key} comment={comment} rowId={rowId} fontScale={fontScale} />
      ))}
    </View>
  )
}

/** Several items at once: how many and what happened, opening the list. */
function ItemsLine({
  rows,
  note,
  fontScale,
  chat,
  openOriginChat
}: {
  rows: readonly BotItemsCardRow[]
  note: BotItemNoteView
  fontScale: number
  chat: BotItemsCardChat | null
  openOriginChat: (() => void) | null
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const open = useContext(BotItemOpenContext)
  const sheet = useMobileNativeChatDetailsSheet()
  const label = botItemsCardSummary(rows, t) ?? ''
  const preview =
    chat && !openOriginChat
      ? t('bots.items.chat.card.inChat', 'in {{chat}}', { chat: chat.name })
      : undefined
  return (
    <>
      <MobileNativeChatNotificationRow
        leading={<ListTodo size={NOTIFICATION_MARK} strokeWidth={2} color={colors.textMuted} />}
        title={label}
        preview={preview}
        onPress={sheet.show}
        fontScale={fontScale}
      />
      <MobileNativeChatDetailsSheet sheet={sheet} title={label}>
        <MobileNativeChatBotItemList
          rows={rows}
          note={note}
          open={open ? (uid) => sheet.close(() => open(uid)) : null}
          openChat={
            chat && openOriginChat
              ? {
                  label: t('bots.items.menu.openChat', 'Open {{chat}}', { chat: chat.name }),
                  onPress: () => sheet.close(openOriginChat)
                }
              : null
          }
        />
      </MobileNativeChatDetailsSheet>
    </>
  )
}

function NoteOriginChatLink({
  chat,
  onPress,
  fontScale
}: {
  chat: BotItemsCardChat
  onPress: () => void
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const label = t('bots.items.chat.card.fromChat', 'From {{chat}}', { chat: chat.name })
  return (
    <View style={styles.originChatRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t('bots.items.menu.openChat', 'Open {{chat}}', { chat: chat.name })}
        onPress={onPress}
        style={({ pressed }) => [styles.originChatLink, pressed && pressedStyle]}
        testID="bot-item-chat-note-from-chat"
      >
        <Text numberOfLines={1} style={[styles.originChatText, chatMetaType(fontScale)]}>
          {label}
        </Text>
        <ChevronRight
          size={TRANSCRIPT_CHEVRON_SIZE * fontScale}
          strokeWidth={2}
          color={colors.textMuted}
        />
      </Pressable>
    </View>
  )
}

export function MobileNativeChatBotItemNoteRow({
  note,
  rowId,
  fontScale,
  othersInReply = false,
  quietCompletionUids
}: {
  note: BotItemNoteView
  rowId: string
  fontScale: number
  /** The turn's reply says what else changed, so only the questions draw here. */
  othersInReply?: boolean
  quietCompletionUids?: ReadonlySet<string>
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const open = useContext(BotItemOpenContext)
  const openChat = useContext(BotChatOpenContext)
  const chat = botItemsCardChat(note, t)
  const openOriginChat =
    chat && openChat && (chat.chatId || chat.home) ? () => openChat(chat) : null
  const rows = botItemsCardRows(note, t)
  const asks = rows.filter(botItemsCardWaits)
  const others = botItemsCardOthers(rows)
  // A question that was answered, and an item the owner wrote on, each keep a line.
  const lines = rows.filter((row) => !asks.includes(row) && !others.includes(row))
  const drawnOthers = othersInReply ? [] : others
  const isReceiptRow = (row: BotItemsCardRow) =>
    row.item.status === 'done' && quietCompletionUids?.has(row.item.uid) === true
  const receiptRows = quietCompletionUids?.size ? drawnOthers.filter(isReceiptRow) : []
  const remainingOthers = quietCompletionUids?.size
    ? drawnOthers.filter((row) => !isReceiptRow(row))
    : drawnOthers
  const single = remainingOthers.length === 1 ? remainingOthers : []
  const itemLines = othersInReply ? lines : [...lines, ...receiptRows, ...single]
  return (
    <View style={styles.row} testID={mobileNativeChatRowId(rowId)}>
      {asks.length > 0 ? (
        <View style={styles.asks}>
          {asks.map((row) => (
            <MobileNativeChatBotItemAskRow
              key={row.key}
              row={row}
              note={note}
              rowId={rowId}
              fontScale={fontScale}
              open={open}
            />
          ))}
        </View>
      ) : null}
      {lines.length + drawnOthers.length > 0 ? (
        <View style={asks.length > 0 ? styles.linesUnderAsks : undefined}>
          {itemLines.map((row) => (
            <ItemLine
              key={row.key}
              row={row}
              note={note}
              rowId={rowId}
              fontScale={fontScale}
              omitChat={openOriginChat !== null}
              quietCompletion={isReceiptRow(row)}
            />
          ))}
          {remainingOthers.length > 1 ? (
            <ItemsLine
              rows={remainingOthers}
              note={note}
              fontScale={fontScale}
              chat={chat}
              openOriginChat={openOriginChat}
            />
          ) : null}
          {openOriginChat && chat ? (
            <NoteOriginChatLink chat={chat} onPress={openOriginChat} fontScale={fontScale} />
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

/** A note's row; an empty one for item mail (its note shows the change) and a note folded into another,
 *  as on the desktop; null for any other message. */
export function mobileNativeChatBotItemRow(
  message: NativeChatMessage,
  rowId: string,
  fontScale: number,
  othersInReply: boolean,
  quietCompletionUids?: ReadonlySet<string>
): React.JSX.Element | null {
  if (message.botItemNote) {
    return (
      <MobileNativeChatBotItemNoteRow
        note={message.botItemNote}
        rowId={rowId}
        fontScale={fontScale}
        othersInReply={othersInReply}
        quietCompletionUids={quietCompletionUids}
      />
    )
  }
  const folded =
    message.role === 'system' && message.blocks.length === 0 && !isNativeChatOrcaCard(message)
  return isBotItemMail(message) || folded ? <View testID={mobileNativeChatRowId(rowId)} /> : null
}
