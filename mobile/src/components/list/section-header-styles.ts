import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

// Only ListGroup imports this, so it rides in ListGroup's page chunk.
export const sectionHeaderStylesSheet = themedStyleSheet((colors) => ({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    // LIST_ROW_PADDING: headers line up with the row text.
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xsm
  },
  toggleRow: { alignItems: 'stretch', paddingTop: 0, paddingBottom: 0 },
  // The label's spacer takes the free width, so centring only moves the chevron and action, vertically.
  toggleBand: {
    minHeight: 44,
    justifyContent: 'center',
    paddingTop: spacing.lg,
    paddingBottom: spacing.xs
  },
  // 16 + 22 + 6 = 44 pt: exact 44 pt touch band with balanced 6 pt gap above the group card.
  toggleBandProminent: { paddingBottom: spacing.xsm },
  label: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xsm },
  titleGroup: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.xsm,
    flexShrink: 1,
    minWidth: 0
  },
  first: { paddingTop: spacing.xs },
  pressed: { opacity: 0.6 },
  title: { ...type.sectionHeader, color: colors.textSecondary, flexShrink: 1 },
  titleProminent: { ...type.sectionHeaderProminent, color: colors.textPrimary },
  count: { ...type.footnote, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  spacer: { flex: 1 }
}))
