import { StyleSheet } from 'react-native'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'
import {
  CHAT_CARD_GAP,
  CHAT_CARD_INSET,
  CHAT_CARD_SLOT,
  CHAT_CARD_TEXT,
  chatCardEdge
} from '../kit/mobile-native-chat-card-layout'
import { chatMetaType, chatRowType } from './mobile-native-chat-message-styles'

const GLYPH = 20

export const BOT_ITEMS_CARD_GLYPH = GLYPH

export function botItemsCardType(fontScale: number) {
  return { title: chatRowType(fontScale), sub: chatMetaType(fontScale) }
}

export const mobileNativeChatBotItemNoteStyles = themedStyleSheet((colors) => ({
  row: { paddingHorizontal: spacing.lg },
  card: { ...chatCardEdge(colors), overflow: 'hidden' },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: CHAT_CARD_GAP,
    padding: CHAT_CARD_INSET
  },
  ask: { alignItems: 'flex-start' },
  rule: {
    position: 'absolute',
    top: 0,
    left: CHAT_CARD_TEXT,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle
  },
  glyph: { width: CHAT_CARD_SLOT, alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, minWidth: 0 },
  title: { color: colors.textPrimary, fontWeight: '500' },
  sub: { color: colors.textSecondary },
  chevron: { marginLeft: -spacing.xs },
  more: { color: colors.textSecondary, flex: 1 },
  reply: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radii.control,
    backgroundColor: colors.cardPillFill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center'
  },
  replyLabel: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  quote: {
    marginLeft: CHAT_CARD_TEXT,
    marginRight: 12,
    marginBottom: 10,
    paddingLeft: 10,
    gap: spacing.xs,
    borderLeftWidth: 2,
    borderLeftColor: colors.separator
  }
}))
