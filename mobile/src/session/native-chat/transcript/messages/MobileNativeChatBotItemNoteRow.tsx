// Item changes in a bot chat as one Items card: a row per item (where it is now, its title, what happened),
// asks as rows with Reply, and the owner's comments quoted under their item. Rows open the item where the
// screen can open one; another chat's changes name that chat in the header.
import { useContext, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight, ListTodo } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { isNativeChatOrcaCard } from '../../../../../../src/shared/native-chat/native-chat-orca-card'
import { stripSentImagePromptMarkers } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { isBotItemMail } from '../../../../../../src/shared/bots/bot-item-note-runs'
import { resolveBotItemOwnerName } from '../../../../../../src/shared/bots/bot-item-owner'
import type { BotItemNoteView } from '../../../../../../src/shared/bots/bot-item-note'
import { BotChatOpenContext, BotItemOpenContext } from '../../../../bots/bot-item-open'
import { MobileBotItemCommentImages } from '../../../../bots/items/MobileBotItemCommentAttachments'
import { MobileBotItemStatusIcon } from '../../../../bots/items/MobileBotItemStatusIcon'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { Prose } from '../message-content/MobileNativeChatProse'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import { useMobileNativeChatRowVisible } from '../viewport/mobile-native-chat-row-visibility'
import { MobileNativeChatBotItemAskRow } from './MobileNativeChatBotItemAskRow'
import {
  BOT_ITEMS_CARD_ROWS_SHOWN,
  botItemsCardActor,
  botItemsCardCount,
  botItemsCardResult,
  botItemsCardRowLabel,
  botItemsCardRows,
  type BotItemsCardComment,
  type BotItemsCardRow
} from './mobile-native-chat-bot-items-card'
import {
  botItemsCardGlyphSize,
  botItemsCardType,
  mobileNativeChatBotItemNoteStyles as stylesSheet
} from './mobile-native-chat-bot-item-note-styles'
import { TEXT_SIZE } from './mobile-native-chat-message-styles'

/** The owner's comment reads a step below the chat's body text, quoted under its item. */
const QUOTE_SCALE = 15 / TEXT_SIZE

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
          fontScale={fontScale * QUOTE_SCALE}
        />
      ) : null}
    </View>
  )
}

function ItemRow({
  row,
  rowId,
  fontScale,
  open
}: {
  row: BotItemsCardRow
  rowId: string
  fontScale: number
  open: ((itemUid: string) => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const type = botItemsCardType(fontScale)
  const onPress = open ? () => open(row.item.uid) : undefined
  return (
    <View>
      <Pressable
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={botItemsCardRowLabel(row, t)}
        accessibilityHint={
          onPress ? t('bots.items.chat.opensInItems', 'Opens in Items') : undefined
        }
        disabled={!onPress}
        onPress={onPress}
        style={({ pressed }) => [styles.item, pressed && onPress && pressedStyle]}
      >
        <View style={styles.rule} />
        <View style={styles.glyph}>
          <MobileBotItemStatusIcon
            status={row.item.status}
            size={botItemsCardGlyphSize(row.item.status)}
          />
        </View>
        <View style={styles.words}>
          <Text numberOfLines={1} style={[styles.title, type.title]}>
            {row.item.title}
          </Text>
          {row.detail ? (
            <Text numberOfLines={2} style={[styles.sub, type.sub]}>
              {row.detail}
            </Text>
          ) : null}
        </View>
        <Text numberOfLines={1} style={[styles.value, type.value]}>
          {botItemsCardResult(row.result, t)}
        </Text>
      </Pressable>
      {row.comments.map((comment) => (
        <CommentQuote key={comment.key} comment={comment} rowId={rowId} fontScale={fontScale} />
      ))}
    </View>
  )
}

function CardHeader({
  note,
  rows,
  fontScale
}: {
  note: BotItemNoteView
  rows: readonly BotItemsCardRow[]
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const openChat = useContext(BotChatOpenContext)
  const type = botItemsCardType(fontScale)
  const ownerName = resolveBotItemOwnerName(note.owner)
  const actor = botItemsCardActor(note, t)
  const chat = actor?.chat
  const right = (
    <Text numberOfLines={1} style={[styles.headerRight, type.header]}>
      {actor ? actor.label : botItemsCardCount(rows, t)}
    </Text>
  )
  return (
    <View style={styles.header}>
      <View style={styles.headerLead}>
        <ListTodo size={13 * fontScale} strokeWidth={2} color={colors.textMuted} />
        <Text numberOfLines={1} style={[styles.headerLabel, type.header]}>
          {ownerName
            ? t('bots.items.chat.card.itemsFor', 'Items · For {{name}}', { name: ownerName })
            : t('bots.items.chat.card.items', 'Items')}
        </Text>
      </View>
      {chat && openChat ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('bots.items.chat.openChat', 'Open {{chat}}', { chat: chat.name })}
          hitSlop={{ top: 8, bottom: 8 }}
          onPress={() => openChat(chat)}
          style={({ pressed }) => pressed && pressedStyle}
        >
          {right}
        </Pressable>
      ) : (
        right
      )}
    </View>
  )
}

export function MobileNativeChatBotItemNoteRow({
  note,
  rowId,
  fontScale
}: {
  note: BotItemNoteView
  rowId: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const open = useContext(BotItemOpenContext)
  const [expanded, setExpanded] = useState(false)
  const type = botItemsCardType(fontScale)
  const rows = botItemsCardRows(note, t)
  const shown = expanded
    ? rows
    : rows.filter((row, index) => row.result.kind === 'ask' || index < BOT_ITEMS_CARD_ROWS_SHOWN)
  const hidden = rows.length - shown.length
  return (
    <View style={styles.row} testID={mobileNativeChatRowId(rowId)}>
      <View style={styles.card}>
        <CardHeader note={note} rows={rows} fontScale={fontScale} />
        {shown.map((row) =>
          row.result.kind === 'ask' ? (
            <MobileNativeChatBotItemAskRow
              key={row.key}
              row={row}
              fontScale={fontScale}
              open={open}
            />
          ) : (
            <ItemRow key={row.key} row={row} rowId={rowId} fontScale={fontScale} open={open} />
          )
        )}
        {hidden > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setExpanded(true)}
            style={({ pressed }) => [styles.item, pressed && pressedStyle]}
          >
            <View style={styles.rule} />
            <View style={styles.glyph} />
            <Text style={[styles.more, type.sub]}>
              {t('bots.items.chat.card.more', '{{count}} more', { count: hidden })}
            </Text>
            <ChevronRight size={14} strokeWidth={2} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}

/** A note's row; an empty one for item mail (its note shows the change) and a note folded into another,
 *  as on the desktop; null for any other message. */
export function mobileNativeChatBotItemRow(
  message: NativeChatMessage,
  rowId: string,
  fontScale: number
): React.JSX.Element | null {
  if (message.botItemNote) {
    return (
      <MobileNativeChatBotItemNoteRow
        note={message.botItemNote}
        rowId={rowId}
        fontScale={fontScale}
      />
    )
  }
  const folded =
    message.role === 'system' && message.blocks.length === 0 && !isNativeChatOrcaCard(message)
  return isBotItemMail(message) || folded ? <View testID={mobileNativeChatRowId(rowId)} /> : null
}
