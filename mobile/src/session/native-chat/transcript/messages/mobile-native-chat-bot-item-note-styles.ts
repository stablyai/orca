import {
  chatMetaType,
  scaledType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from './mobile-native-chat-message-styles'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'
import { MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP } from './mobile-native-chat-activity-join'

/** A question's chips keep their larger type. */
export function chipLook(fontScale: number, ask: boolean) {
  return {
    minHeight: (ask ? 22 : 20) * fontScale,
    type: ask ? scaledType(15, fontScale, 4) : chatMetaType(fontScale)
  }
}

export const mobileNativeChatBotItemNoteStyles = themedStyleSheet((colors) => ({
  row: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    gap: MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP
  },
  ask: { gap: spacing.md, paddingVertical: spacing.md },
  line: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT
  },
  icon: { width: TRANSCRIPT_GLYPH_SLOT, alignItems: 'center', justifyContent: 'center' },
  askIcon: { width: spacing.xl, alignItems: 'center', justifyContent: 'center' },
  lineColumn: { flex: 1, minWidth: 0, gap: spacing.xs },
  // Multi-item horizontal lead: flexes beside the chips column so long leads wrap rather than squeeze chips.
  flow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.xs
  },
  // Single-item sentence inside vertical lineColumn: no flex: 1 so Yoga computes wrapped height on native.
  columnFlow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.xs
  },
  flowChip: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%', flexShrink: 1 },
  beside: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs },
  stacked: { flex: 1, minWidth: 0 },
  lead: { flexShrink: 0 },
  chips: { flex: 1, minWidth: 0, alignItems: 'flex-start', paddingVertical: 2.5, gap: 5 },
  text: { color: colors.textSecondary, flexShrink: 1 },
  ownerName: { color: colors.textPrimary, fontWeight: '500' },
  more: { color: colors.textSecondary },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    maxWidth: '100%',
    flexShrink: 1,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised
  },
  chipText: {
    flexShrink: 1,
    color: colors.textSecondary
  },
  commentColumn: { alignItems: 'flex-end', gap: spacing.xs },
  commentImages: { width: '88%' },
  comment: { gap: spacing.xs },
  // With the lines' gap, the 12 pt a note row (4) and a message row (8) leave between them.
  belowAnother: { marginTop: spacing.md - MOBILE_NATIVE_CHAT_ACTIVITY_ROW_GAP },
  commentOn: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6
  }
}))
