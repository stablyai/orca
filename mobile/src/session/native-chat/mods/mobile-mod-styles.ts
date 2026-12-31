import { StyleSheet } from 'react-native'
import { COMPOSER_LINE_HEIGHT } from '../../../components/composer-input/composer-input-styles'
import { radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'

export const FIELD_LINE_HEIGHT = COMPOSER_LINE_HEIGHT
const CONTROL_HEIGHT = 40

export const stylesSheet = themedStyleSheet((colors) => ({
  // A mod paints inside its own site, never over Orca's UI around it.
  site: { position: 'relative', minWidth: 0, overflow: 'hidden' },
  text: { ...type.chatRow, color: colors.textPrimary, maxWidth: '100%' },
  mono: { fontFamily: type.code.fontFamily },
  link: { color: colors.accentBlue },
  faint: { color: colors.textMuted },
  button: {
    maxWidth: '100%',
    minHeight: CONTROL_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: 'transparent'
  },
  card: { paddingVertical: spacing.sm, alignItems: 'stretch', justifyContent: 'flex-start' },
  outline: { borderColor: colors.floatingCardBorder },
  primary: { backgroundColor: colors.surfaceBright },
  secondary: { backgroundColor: colors.chatPanel },
  plain: { paddingHorizontal: spacing.sm },
  buttonLabel: { ...type.buttonCompact, color: colors.textPrimary, flexShrink: 1 },
  primaryLabel: { color: colors.bgBase },
  field: { minWidth: 0, gap: spacing.xs, flexShrink: 1 },
  fieldLabel: { ...type.meta, color: colors.textMuted },
  // A field beside other things takes the room left, or a line of its own.
  inRow: { flexGrow: 1, flexBasis: 144 },
  fieldRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm },
  input: {
    flex: 1,
    minWidth: 0,
    height: CONTROL_HEIGHT,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    backgroundColor: 'transparent'
  },
  inputLines: { height: undefined, paddingVertical: spacing.sm, textAlignVertical: 'top' },
  select: { justifyContent: 'space-between' },
  selectLabel: { fontWeight: '400' },
  progress: { minWidth: 0, gap: spacing.xs, alignSelf: 'stretch', flexShrink: 1 },
  progressLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  progressLabel: { ...type.meta, color: colors.textSecondary, flex: 1, minWidth: 0 },
  progressValue: { ...type.meta, color: colors.textMuted },
  track: {
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  fill: { height: '100%', borderRadius: radii.pill, backgroundColor: colors.accentBlue },
  code: {
    padding: spacing.sm,
    borderRadius: radii.control,
    backgroundColor: colors.chatPanel,
    maxWidth: '100%'
  },
  codeText: { ...type.codeDense, color: colors.textPrimary },
  unsupported: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.control,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.borderSubtle
  },
  unsupportedText: { ...type.meta, color: colors.textMuted },
  inset: { paddingHorizontal: spacing.lg },
  placed: { marginHorizontal: spacing.lg, marginTop: spacing.sm },
  bandContent: { paddingTop: spacing.sm, paddingBottom: spacing.xs },
  paneRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs
  },
  paneChip: {
    maxWidth: '100%',
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.floatingCardBorder
  },
  paneBody: { minHeight: 96, overflow: 'hidden' }
}))
