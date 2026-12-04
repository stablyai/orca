import { themedStyleSheet } from '../../../theme/themed-styles'
import { radii, spacing, type } from '../../../theme/mobile-theme'

export const cardStyles = themedStyleSheet((colors) => ({
  surface: { marginVertical: spacing.sm, gap: spacing.sm },
  card: {
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.floatingCardBorder,
    backgroundColor: colors.chatPanel,
    padding: spacing.md
  },
  nestedCard: {
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.md
  },
  column: { gap: spacing.sm, minWidth: 0 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  placeholder: { height: 20, borderRadius: radii.mark, backgroundColor: colors.bgRaised },
  loading: {
    height: 64,
    marginVertical: spacing.sm,
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.chatPanel
  },
  text: { ...type.body, color: colors.textPrimary },
  caption: { ...type.footnote, color: colors.textSecondary },
  label: { ...type.footnote, color: colors.textSecondary },
  divider: { height: 1, backgroundColor: colors.separator },
  dividerVertical: { width: 1, alignSelf: 'stretch', backgroundColor: colors.separator },
  button: {
    minHeight: 40,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.choiceBorder,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start'
  },
  buttonPrimary: { backgroundColor: colors.surfaceBright, borderColor: colors.surfaceBright },
  buttonBorderless: { borderColor: 'transparent', paddingHorizontal: spacing.sm },
  buttonText: { ...type.buttonCompact, color: colors.textPrimary },
  buttonTextPrimary: { color: colors.bgBase },
  disabled: { opacity: 0.4 },
  field: {
    ...type.field,
    color: colors.textPrimary,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    borderRadius: radii.control,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 44
  },
  fieldInvalid: { borderColor: colors.statusRed },
  fieldError: { ...type.chatMeta, color: colors.statusRed },
  check: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 36 },
  chip: {
    minHeight: 32,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.choiceBorder,
    justifyContent: 'center'
  },
  chipOn: { backgroundColor: colors.choiceSelectedFill, borderColor: colors.textPrimary },
  chipText: { ...type.buttonCompact, color: colors.textPrimary },
  sliderHead: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm },
  value: { ...type.meta, color: colors.textPrimary },
  metricValue: { ...type.detailTitle, color: colors.textPrimary, fontVariant: ['tabular-nums'] },
  metricDelta: { ...type.chatMeta },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: colors.separator,
    paddingVertical: spacing.xs
  },
  tableCell: {
    ...type.footnote,
    color: colors.textPrimary,
    paddingHorizontal: spacing.xs,
    minWidth: 72
  },
  tableHead: { color: colors.textSecondary, fontWeight: '600' },
  issues: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginVertical: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  issuesBody: { flex: 1, gap: 2 },
  issuesTitle: { ...type.footnote, fontWeight: '600', color: colors.textPrimary },
  issueLine: { ...type.codeDense, color: colors.textSecondary },
  removed: { ...type.chatMeta, color: colors.textMuted, marginVertical: spacing.sm },
  sendFailed: { ...type.chatMeta, color: colors.statusRed },
  success: { color: colors.statusGreen },
  danger: { color: colors.statusRed },
  muted: { color: colors.textMuted },
  image: { borderRadius: radii.mark, maxWidth: '100%' }
}))
