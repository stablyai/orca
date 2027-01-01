import { StyleSheet } from 'react-native'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

const TILE_SIZE = 28
const METER_LABEL_WIDTH = 32
const METER_GAP = 10

export const mobileHomeUsageStylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1 },
  content: { paddingHorizontal: spacing.lg },
  displayToggle: { marginTop: spacing.lg, marginBottom: spacing.sm },
  displayToggleFirst: { marginTop: spacing.xs, marginBottom: spacing.sm },
  card: { paddingVertical: 14, paddingHorizontal: spacing.lg, backgroundColor: colors.sheetGroup },
  cardSeparated: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator },
  head: { flexDirection: 'row', alignItems: 'center', gap: METER_GAP, marginBottom: 4 },
  tile: {
    width: TILE_SIZE,
    height: TILE_SIZE,
    borderRadius: radii.tile,
    backgroundColor: colors.translucentFill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  headText: { flex: 1, minWidth: 0 },
  cardTitle: { fontSize: 16, lineHeight: 22, color: colors.textPrimary },
  cardSubtitle: { fontSize: 13, lineHeight: 17, color: colors.textSecondary, marginTop: 1 },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.skillTokenSurface
  },
  badgeText: { fontSize: 12, color: colors.accentBlue },
  meter: { flexDirection: 'row', alignItems: 'flex-start', gap: METER_GAP, marginTop: 6 },
  meterStacked: { marginTop: 6, gap: 4 },
  meterBody: { gap: 2 },
  meterBodyBeside: { flex: 1, minWidth: 0, gap: 2 },
  meterTrackRow: { flexDirection: 'row', alignItems: 'center', gap: METER_GAP },
  // A minimum, not a fixed width: translated window names ("5小时", "7 дн.") must not truncate.
  meterLabel: { minWidth: METER_LABEL_WIDTH, fontSize: 13, color: colors.textSecondary },
  meterLabelWide: { fontSize: 13, color: colors.textSecondary },
  track: {
    flex: 1,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: radii.pill },
  meterValue: {
    minWidth: 40,
    fontSize: 13,
    color: colors.textPrimary,
    textAlign: 'right',
    fontVariant: ['tabular-nums']
  },
  reset: { fontSize: 12, color: colors.textMuted },
  statusNote: {
    marginTop: spacing.xs
  }
}))
