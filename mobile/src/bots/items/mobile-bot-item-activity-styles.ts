import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const styles = themedStyleSheet((colors) => ({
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
  link: { color: colors.textSecondary, textDecorationLine: 'underline' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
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
  meta: { fontSize: typography.metaSize, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))
