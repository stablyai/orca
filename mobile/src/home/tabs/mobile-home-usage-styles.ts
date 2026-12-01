import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

// The check, the "5h"/"7d" labels and the Show all row share Home's status column, so every row's text starts
// at the same inset as the group's separators.
const LEADING_COLUMN_WIDTH = 24
const VALUE_GAP = 10

export const mobileHomeUsageStylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1 },
  content: { paddingHorizontal: spacing.lg },
  loading: { alignItems: 'center', paddingVertical: 60 },
  row: { paddingVertical: 10, paddingHorizontal: spacing.lg, backgroundColor: colors.bgPanel },
  rowPressed: { backgroundColor: colors.bgRaised },
  head: { flexDirection: 'row', alignItems: 'center', minHeight: 20 },
  leading: { width: LEADING_COLUMN_WIDTH, flexShrink: 0, justifyContent: 'center' },
  name: { flex: 1, minWidth: 0, fontSize: 16, lineHeight: 20, color: colors.textPrimary },
  reset: {
    flexShrink: 0,
    marginLeft: VALUE_GAP,
    fontSize: 13,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  meter: { flexDirection: 'row', alignItems: 'center', height: 16, marginTop: 5 },
  meterLabel: { fontSize: 12, color: colors.textMuted },
  track: {
    flex: 1,
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  // The 7d bar is a hair thinner, so the 5h one reads first.
  trackWeekly: { height: 3 },
  // Holds the place of a missing bar, so the dash sits in the value column with the other percentages.
  trackGap: { flex: 1 },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: radii.pill },
  meterValue: {
    flexShrink: 0,
    minWidth: 40,
    marginLeft: VALUE_GAP,
    fontSize: 13,
    color: colors.textPrimary,
    textAlign: 'right',
    fontVariant: ['tabular-nums']
  },
  meterValueMuted: { color: colors.textMuted },
  empty: {
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
    paddingVertical: 28,
    marginTop: 32
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '600',
    color: colors.textPrimary,
    marginTop: spacing.sm,
    marginBottom: spacing.xs
  },
  emptyBody: { fontSize: 15, lineHeight: 20, color: colors.textSecondary, textAlign: 'center' },
  showAllLabel: { flex: 1, fontSize: 16, color: colors.accentBlue },
  // The chevron's stroke ends about 5 pt inside its 16 pt box; pull it out so it ends where the % column does.
  showAllChevron: { marginRight: -5 }
}))
