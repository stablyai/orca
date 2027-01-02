import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const styles = themedStyleSheet((colors) => ({
  earlierButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: LIST_ROW_PADDING
  },
  earlierLabel: {
    fontSize: typography.bodySize,
    lineHeight: 20,
    fontWeight: '500',
    color: colors.textSecondary
  },
  // As tall as the Show earlier button it stands in for, on the rows' text edges.
  earlierFailed: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: LIST_ROW_PADDING,
    paddingRight: LIST_ROW_PADDING - spacing.xs
  },
  earlierFailedText: { flex: 1, minWidth: 0, fontSize: 13, color: colors.textSecondary },
  foldedAsk: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    marginVertical: spacing.xs,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.sm,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  foldedAskIcon: { width: 14, alignItems: 'center', justifyContent: 'center' },
  foldedAskText: {
    flex: 1,
    minWidth: 0,
    fontSize: typography.bodySize,
    lineHeight: 20,
    color: colors.textMuted
  },
  foldedAskAnswer: { color: colors.textSecondary },
  event: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: LIST_ROW_PADDING
  },
  workerStart: { alignItems: 'center', paddingVertical: spacing.xs },
  // The glyph sits on the rows' text edge; its words start 8 after it.
  eventIcon: { width: 14, height: 20, alignItems: 'center', justifyContent: 'center' },
  eventBody: { flex: 1, minWidth: 0 },
  line: { fontSize: typography.bodySize, lineHeight: 20, color: colors.textMuted },
  none: { paddingHorizontal: LIST_ROW_PADDING, paddingTop: spacing.xs },
  actor: { fontWeight: '500', color: colors.textSecondary },
  edits: { gap: spacing.xs },
  inline: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.xs },
  inlineText: { flexShrink: 1, minWidth: 0 },
  // One text line tall, so it stays by the first line of a long title.
  chevron: { height: 20, justifyContent: 'center' },
  chevronClosed: { transform: [{ rotate: '-90deg' }] },
  diff: {
    marginTop: 2,
    paddingLeft: spacing.sm,
    borderLeftWidth: 2,
    borderLeftColor: colors.borderSubtle,
    gap: 2
  },
  removed: {
    fontSize: typography.bodySize,
    lineHeight: 20,
    color: colors.textMuted,
    textDecorationLine: 'line-through'
  },
  added: { fontSize: typography.bodySize, lineHeight: 20, color: colors.textPrimary },
  meta: {
    ...type.meta,
    color: colors.textMuted,
    alignSelf: 'center',
    flexShrink: 0
  }
}))
