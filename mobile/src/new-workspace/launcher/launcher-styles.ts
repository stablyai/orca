import { StyleSheet } from 'react-native'
import { LIST_LEADING_INSET } from '../../components/list/ListGroup'
import { COMPOSER_CONTROL_SIZE } from '../../components/composer-input/composer-input-styles'
import { feedback, radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const launcherStylesSheet = themedStyleSheet((colors) => ({
  // On the page an icon beside a long label shrinks with it.
  fixed: { flexShrink: 0 },
  // The list clips to its own height, so it takes the 44 pt and overhangs the row for its pills.
  mentions: {
    flex: 1,
    minWidth: 0,
    height: 44,
    marginVertical: (COMPOSER_CONTROL_SIZE - 44) / 2
  },
  mentionsContent: { alignItems: 'center', gap: spacing.sm },
  mentionTarget: { height: 44, justifyContent: 'center' },
  mentionPill: {
    height: COMPOSER_CONTROL_SIZE,
    maxWidth: 180,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    paddingLeft: spacing.xsm,
    paddingRight: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xsm,
    paddingHorizontal: spacing.xsm,
    paddingTop: spacing.xs,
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
    backgroundColor: colors.translucentFill
  },
  dictating: { flex: 1, minWidth: 0 },
  controls: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  // The sheet is the box, so its text and toolbar sit straight on it.
  unframed: { borderWidth: 0, borderRadius: 0, padding: 0, backgroundColor: 'transparent' },
  // The page ignores hitSlop, so the space between keeps a thumb on one of them.
  mic: { flexShrink: 0, width: 44, alignItems: 'center', marginLeft: spacing.sm },
  send: { flexShrink: 0, width: 44, alignItems: 'flex-end', marginLeft: -spacing.xs },
  agentIconButton: {
    flexShrink: 0,
    width: COMPOSER_CONTROL_SIZE,
    height: COMPOSER_CONTROL_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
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
    backgroundColor: colors.translucentFill
  },
  agentText: { ...type.chatMeta, flexShrink: 1, color: colors.textPrimary },
  agentDetail: { color: colors.textSecondary },
  ask: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    paddingBottom: spacing.md,
    paddingHorizontal: spacing.xsm
  },
  // Below this the answers drop under the question instead of breaking its words.
  askCopy: { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 150, gap: spacing.xxs },
  askChoices: { flexDirection: 'row', gap: spacing.sm },
  askTitle: { ...type.chatMeta, color: colors.textPrimary },
  askCommandFrame: { maxHeight: 60 },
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
  aboveSearch: { marginBottom: spacing.sm },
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
