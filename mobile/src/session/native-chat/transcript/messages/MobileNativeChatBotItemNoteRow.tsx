// Item changes in a bot chat as one Items card: a row per item (its title, then the state it ended in),
// asks as rows with Reply, and the owner's comments quoted under their item. Rows open the item where the
// screen can open one; another chat's changes name that chat on the state line, which opens it.
import { useContext, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { isNativeChatOrcaCard } from '../../../../../../src/shared/native-chat/native-chat-orca-card'
import { stripSentImagePromptMarkers } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { isBotItemMail } from '../../../../../../src/shared/bots/bot-item-note-runs'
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
  botItemsCardRows,
  botItemsCardState,
  type BotItemsCardComment,
  type BotItemsCardRow
} from './mobile-native-chat-bot-items-card'
import {
  BOT_ITEMS_CARD_GLYPH,
  botItemsCardType,
  mobileNativeChatBotItemNoteStyles as stylesSheet
} from './mobile-native-chat-bot-item-note-styles'
import { chatReadingSize } from '../../../../theme/chat-reading-size'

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

function ItemRow({
  row,
  first,
  note,
  rowId,
  fontScale,
  open
}: {
  row: BotItemsCardRow
  first: boolean
  note: BotItemNoteView
  rowId: string
  fontScale: number
  open: ((itemUid: string) => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const openChat = useContext(BotChatOpenContext)
  const type = botItemsCardType(fontScale)
  const onPress = open ? () => open(row.item.uid) : undefined
  const state = botItemsCardState(row, note, t)
  const chat = state.chat
  const stateLine = (
    <Text numberOfLines={2} style={[styles.sub, type.sub]}>
      {state.text}
    </Text>
  )
  return (
    <View>
      <Pressable
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={[row.item.title, state.text].join(', ')}
        accessibilityHint={
          onPress ? t('bots.items.chat.opensInItems', 'Opens in Items') : undefined
        }
        disabled={!onPress}
        onPress={onPress}
        style={({ pressed }) => [styles.item, pressed && onPress && pressedStyle]}
      >
        {first ? null : <View style={styles.rule} />}
        <View style={styles.glyph}>
          <MobileBotItemStatusIcon status={row.item.status} size={BOT_ITEMS_CARD_GLYPH} />
        </View>
        <View style={styles.words}>
          <Text numberOfLines={2} style={[styles.title, type.title]}>
            {row.item.title}
          </Text>
          {chat && openChat ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('bots.items.chat.openChat', 'Open {{chat}}', {
                chat: chat.name
              })}
              hitSlop={{ top: 6, bottom: 6 }}
              onPress={() => openChat(chat)}
              style={({ pressed }) => pressed && pressedStyle}
            >
              {stateLine}
            </Pressable>
          ) : (
            stateLine
          )}
        </View>
        {onPress ? (
          <ChevronRight
            size={14 * fontScale}
            strokeWidth={2}
            color={colors.textMuted}
            style={styles.chevron}
          />
        ) : null}
      </Pressable>
      {row.comments.map((comment) => (
        <CommentQuote key={comment.key} comment={comment} rowId={rowId} fontScale={fontScale} />
      ))}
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
        {shown.map((row, index) =>
          row.result.kind === 'ask' ? (
            <MobileNativeChatBotItemAskRow
              key={row.key}
              row={row}
              first={index === 0}
              fontScale={fontScale}
              open={open}
            />
          ) : (
            <ItemRow
              key={row.key}
              row={row}
              first={index === 0}
              note={note}
              rowId={rowId}
              fontScale={fontScale}
              open={open}
            />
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
            <ChevronRight
              size={14 * fontScale}
              strokeWidth={2}
              color={colors.textMuted}
              style={styles.chevron}
            />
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
