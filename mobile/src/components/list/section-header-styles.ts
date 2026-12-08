import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { listStyleMetrics as metrics } from './list-style-metrics'

// Only ListGroup imports this, so it rides in ListGroup's page chunk.
export const sectionHeaderStylesSheet = themedStyleSheet((colors) => ({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    // LIST_ROW_PADDING: headers line up with the row text.
    paddingHorizontal: metrics.rowPadding,
    paddingTop: metrics.headerPaddingTop,
    paddingBottom: metrics.headerPaddingBottom
  },
  toggleRow: { alignItems: 'stretch', paddingTop: 0, paddingBottom: 0 },
  // The label's spacer takes the free width, so centring only moves the chevron and action, vertically.
  toggleBand: {
    minHeight: 44,
    justifyContent: 'center',
    paddingTop: metrics.headerPaddingTop,
    paddingBottom: spacing.xs
  },
  label: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xsm },
  first: { paddingTop: spacing.xs },
  pressed: { opacity: 0.6 },
  title: {
    ...type.sectionHeader,
    ...metrics.header,
    color: colors[metrics.headerColor],
    flexShrink: 1
  },
  count: { ...type.footnote, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  spacer: { flex: 1 }
}))
