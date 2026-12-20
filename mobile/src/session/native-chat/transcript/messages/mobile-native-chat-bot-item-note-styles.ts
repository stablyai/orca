import { StyleSheet } from 'react-native'
import type { BotItemStatus } from '../../../../../../src/shared/bots/bot-items'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'

const ROW_LEFT = 14
const GLYPH = 12
const GLYPH_GAP = 10
/** Where a row's words start, so hairlines and quotes line up under the titles. */
const TEXT_LEFT = ROW_LEFT + GLYPH + GLYPH_GAP

/** Dots and rings a little smaller than the drawn glyphs, so they weigh the same in the column. */
export function botItemsCardGlyphSize(status: BotItemStatus): number {
  return status === 'done' || status === 'canceled' || status === 'waiting' ? GLYPH : GLYPH - 2
}

export function botItemsCardType(fontScale: number) {
  return {
    header: { fontSize: 12 * fontScale, lineHeight: 16 * fontScale },
    title: { fontSize: 15 * fontScale, lineHeight: 20 * fontScale },
    sub: { fontSize: 14 * fontScale, lineHeight: 19 * fontScale },
    value: { fontSize: 13 * fontScale, lineHeight: 18 * fontScale }
  }
}

export const mobileNativeChatBotItemNoteStyles = themedStyleSheet((colors) => ({
  row: { paddingHorizontal: spacing.lg },
  // chatPanel: bgRaised on the dark canvas, bgPanel on the light one.
  card: {
    borderRadius: radii.surface,
    backgroundColor: colors.chatPanel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    overflow: 'hidden'
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 9,
    paddingBottom: 7,
    paddingHorizontal: ROW_LEFT
  },
  headerLabel: { color: colors.textMuted, fontWeight: '600', letterSpacing: 0.2 },
  headerLead: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  headerRight: { color: colors.textMuted, fontWeight: '500', flexShrink: 1 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: GLYPH_GAP,
    minHeight: 44,
    paddingLeft: ROW_LEFT,
    paddingRight: 12
  },
  ask: { alignItems: 'flex-start', paddingVertical: 11 },
  rule: {
    position: 'absolute',
    top: 0,
    left: TEXT_LEFT,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  glyph: { width: GLYPH, alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, minWidth: 0, paddingVertical: 7 },
  askWords: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: colors.textPrimary },
  sub: { color: colors.textSecondary },
  value: { color: colors.textSecondary, flexShrink: 0, maxWidth: '45%' },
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
    marginLeft: TEXT_LEFT,
    marginRight: 12,
    marginBottom: 10,
    paddingLeft: 10,
    gap: spacing.xs,
    borderLeftWidth: 2,
    borderLeftColor: colors.separator
  }
}))
