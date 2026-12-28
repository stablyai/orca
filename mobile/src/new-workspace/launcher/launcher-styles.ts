import { StyleSheet } from 'react-native'
import { LIST_LEADING_INSET } from '../../components/list/ListGroup'
import { COMPOSER_CONTROL_SIZE } from '../../components/composer-input/composer-input-styles'
import { feedback, radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const launcherStylesSheet = themedStyleSheet((colors) => ({
  whereRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    marginTop: spacing.xs
  },
  // A computer's name makes three labels, too many for one line of a phone.
  whereRowWraps: { flexWrap: 'wrap' },
  // Together, so the options button never wraps alone.
  whereEnd: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs
  },
  whereLabel: {
    flexShrink: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control
  },
  // A short project name stays whole; a long one still leaves room for the workspace.
  whereProject: { flexShrink: 0, maxWidth: '45%' },
  whereProjectWraps: { flexShrink: 0, maxWidth: '60%' },
  whereLabelOpen: { backgroundColor: colors.translucentFill },
  whereText: {
    ...type.chatRow,
    flexShrink: 1,
    color: colors.textPrimary
  },
  // On the page an icon beside a long label shrinks with it.
  fixed: { flexShrink: 0 },
  dot: { width: 10, height: 10, borderRadius: radii.pill },
  detailsButton: {
    marginLeft: 'auto',
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control
  },
  changedDot: {
    position: 'absolute',
    top: 10,
    right: 9,
    width: 7,
    height: 7,
    borderRadius: radii.pill,
    backgroundColor: colors.accentBlue
  },
  mentions: { flex: 1, minWidth: 0 },
  mentionsContent: { alignItems: 'center', gap: spacing.sm },
  // The page ignores hitSlop, so each pill sits in a 44 pt target that overhangs the row.
  mentionTarget: { height: 44, marginVertical: -spacing.sm, justifyContent: 'center' },
  mentionPill: {
    height: COMPOSER_CONTROL_SIZE,
    maxWidth: 180,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    paddingLeft: spacing.xsm,
    paddingRight: spacing.md,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator
  },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xsm,
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.md
  },
  tag: {
    maxWidth: '100%',
    minHeight: 30,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.tile,
    backgroundColor: colors.skillTokenSurface
  },
  // The page ignores hitSlop, so both targets have their full size and overhang the tag instead.
  tagPress: {
    flexShrink: 1,
    minWidth: 0,
    minHeight: 44,
    marginVertical: -spacing.sm,
    justifyContent: 'center'
  },
  tagRemove: {
    width: 44,
    height: 44,
    marginVertical: -spacing.sm,
    marginLeft: -spacing.md,
    marginRight: -spacing.md,
    alignItems: 'center',
    justifyContent: 'center'
  },
  tagText: { ...type.chatMeta, color: colors.skillToken },
  addButton: {
    flexShrink: 0,
    width: COMPOSER_CONTROL_SIZE,
    height: COMPOSER_CONTROL_SIZE,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.composerControl
  },
  dictating: { flex: 1, minWidth: 0 },
  controls: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  // The page ignores hitSlop: each takes a full 44 pt, kept well apart so a thumb hits only one.
  mic: { flexShrink: 0, width: 44, alignItems: 'center', marginLeft: spacing.md },
  send: { flexShrink: 0, width: 44, alignItems: 'flex-end', marginLeft: spacing.md },
  agentIconButton: {
    flexShrink: 0,
    width: COMPOSER_CONTROL_SIZE,
    height: COMPOSER_CONTROL_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill,
    backgroundColor: colors.composerControl
  },
  agentButton: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: 200,
    height: COMPOSER_CONTROL_SIZE,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.composerControl
  },
  agentText: { ...type.chatMeta, flexShrink: 1, color: colors.textPrimary },
  agentDetail: { color: colors.textSecondary },
  ask: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    paddingTop: spacing.md,
    paddingHorizontal: spacing.sm
  },
  // Below this the answers drop under the question instead of breaking its words.
  askCopy: { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 150, gap: spacing.xxs },
  askChoices: { flexDirection: 'row', gap: spacing.sm },
  askTitle: { ...type.chatMeta, color: colors.textPrimary },
  askCommand: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    color: colors.textSecondary
  },
  askChoice: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  askChoicePicked: { backgroundColor: colors.surfaceBright },
  askChoiceText: { ...type.chatMeta, color: colors.textPrimary },
  askChoiceTextPicked: { color: colors.bgBase, fontWeight: '600' },
  pressed: { opacity: feedback.pressedOpacity },
  disabled: { opacity: feedback.disabledOpacity },
  // Search sheets: the field on top, results filling down to the keyboard.
  searchRoot: { flex: 1, minHeight: 0 },
  searchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingBottom: spacing.md
  },
  searchField: { flex: 1 },
  searchButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  searchButtonText: { ...type.body, color: colors.textMuted },
  pageTop: { height: spacing.sm },
  results: { flex: 1, minHeight: 0 },
  resultsContent: { paddingBottom: spacing.xl },
  sheetRow: { backgroundColor: colors.sheetGroup, overflow: 'hidden' },
  sheetRowFirst: { borderTopLeftRadius: radii.surface, borderTopRightRadius: radii.surface },
  sheetRowLast: { borderBottomLeftRadius: radii.surface, borderBottomRightRadius: radii.surface },
  sheetRowSeparator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: LIST_LEADING_INSET,
    backgroundColor: colors.separator
  },
  empty: {
    ...type.body,
    color: colors.textSecondary,
    textAlign: 'center',
    padding: spacing.xl
  }
}))
