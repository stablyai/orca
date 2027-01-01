import { StyleSheet } from 'react-native'
import { LIST_LEADING_INSET } from '../../components/list/ListGroup'
import {
  COMPOSER_CONTROL_SIZE,
  MESSAGE_PADDING_HORIZONTAL
} from '../../components/composer-input/composer-input-styles'
import { feedback, radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const FIELD_EDGE = 1
/** From the field's edge to its round buttons, on three sides. */
export const FIELD_PADDING = 9
export const FIELD_PADDING_TOP = 14
/** From the sheet's inset to where the task's words start. */
export const FIELD_TEXT_INSET = FIELD_EDGE + FIELD_PADDING + MESSAGE_PADDING_HORIZONTAL

export const TAG_ICON_SIZE = 15
const TAG_HEIGHT = 30
const TAG_PADDING = 10
export const MENTIONS_FADE_START = spacing.sm
export const MENTIONS_FADE_END = spacing.lg

export const launcherStylesSheet = themedStyleSheet((colors) => ({
  // A raised fill, not a bright outline, is what says "write here", most of all on a dark sheet.
  field: {
    paddingTop: FIELD_PADDING_TOP,
    paddingHorizontal: FIELD_PADDING,
    paddingBottom: FIELD_PADDING,
    borderWidth: FIELD_EDGE,
    borderColor: colors.floatingCardBorder,
    // Runs parallel to the round buttons in its corners.
    borderRadius: COMPOSER_CONTROL_SIZE / 2 + FIELD_PADDING + FIELD_EDGE,
    backgroundColor: colors.answerCardSurface
  },
  // On the page an icon beside a long label shrinks with it.
  fixed: { flexShrink: 0 },
  // The list clips to its own height, so it takes the 44 pt and overhangs the row for its pills.
  mentions: {
    flex: 1,
    minWidth: 0,
    height: 44,
    marginVertical: (COMPOSER_CONTROL_SIZE - 44) / 2,
    marginLeft: -MENTIONS_FADE_START
  },
  // At rest each fade lies over this padding, not over a pill.
  mentionsContent: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: MENTIONS_FADE_START,
    paddingRight: MENTIONS_FADE_END
  },
  mentionTarget: { height: 44, justifyContent: 'center' },
  mentionPill: {
    height: COMPOSER_CONTROL_SIZE,
    maxWidth: 180,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    paddingLeft: spacing.sm,
    paddingRight: spacing.md,
    borderRadius: radii.pill,
    // Offered, not chosen: the agent beside it is filled.
    borderWidth: 1,
    borderColor: colors.floatingCardBorder
  },
  tags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xsm,
    paddingHorizontal: MESSAGE_PADDING_HORIZONTAL,
    paddingBottom: spacing.md
  },
  tag: {
    maxWidth: '100%',
    minHeight: TAG_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: TAG_PADDING,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  // The page ignores hitSlop, so both targets have their full size and overhang the tag instead.
  tagPress: {
    flexShrink: 1,
    minWidth: 0,
    minHeight: 44,
    marginVertical: -spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm
  },
  tagIcon: { flexShrink: 0, width: TAG_ICON_SIZE, alignItems: 'center' },
  tagRemove: {
    width: 44,
    height: 44,
    marginVertical: -spacing.sm,
    // The cross itself sits 6 pt after the name and TAG_PADDING before the end.
    marginLeft: spacing.xsm - (44 - TAG_ICON_SIZE) / 2,
    marginRight: -(44 - TAG_ICON_SIZE) / 2,
    alignItems: 'center',
    justifyContent: 'center'
  },
  tagText: { ...type.chatMeta, flexShrink: 1, color: colors.textPrimary },
  tagMoreText: { color: colors.textSecondary },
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
  // The field around it, which also holds the tags, draws the box.
  unframed: { borderWidth: 0, borderRadius: 0, padding: 0, backgroundColor: 'transparent' },
  // Beside Start, each with its own 44 pt of the row.
  mic: { flexShrink: 0, width: 44, alignItems: 'center', marginLeft: spacing.sm },
  sendBesideMic: { flexShrink: 0, marginLeft: (44 - COMPOSER_CONTROL_SIZE) / 2 - spacing.sm },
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
    maxWidth: 220,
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
    paddingLeft: FIELD_TEXT_INSET,
    paddingRight: FIELD_EDGE + FIELD_PADDING
  },
  // Below this the answers drop under the question instead of breaking its words.
  askCopy: { flexGrow: 1, flexShrink: 1, flexBasis: 140, minWidth: 140, gap: spacing.xxs },
  askChoices: { flexDirection: 'row', gap: spacing.sm },
  askTitle: { ...type.chatMeta, color: colors.textPrimary },
  askCommandFrame: { maxHeight: 60 },
  askCommand: {
    fontFamily: typography.monoFamily,
    fontSize: typography.metaSize,
    color: colors.textSecondary
  },
  // The page ignores hitSlop, so the 44 pt target holds a smaller pill.
  askTarget: { minHeight: 44, justifyContent: 'center' },
  askChoice: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  askChoicePicked: { backgroundColor: colors.accentBlue },
  askChoiceText: { ...type.chatMeta, color: colors.textPrimary },
  askChoiceTextPicked: { color: colors.onAccent, fontWeight: '600' },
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
    borderRadius: radii.group,
    backgroundColor: colors.sheetGroup
  },
  searchButtonText: { ...type.body, color: colors.textMuted },
  pageTop: { height: spacing.sm },
  aboveSearch: { marginBottom: spacing.sm },
  results: { flex: 1, minHeight: 0 },
  resultsContent: { paddingBottom: spacing.xl },
  sheetRow: { backgroundColor: colors.sheetGroup, overflow: 'hidden' },
  sheetRowFirst: { borderTopLeftRadius: radii.group, borderTopRightRadius: radii.group },
  sheetRowLast: { borderBottomLeftRadius: radii.group, borderBottomRightRadius: radii.group },
  sheetRowSeparator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: LIST_LEADING_INSET,
    marginRight: spacing.lg,
    backgroundColor: colors.separator
  },
  empty: {
    ...type.body,
    color: colors.textSecondary,
    textAlign: 'center',
    padding: spacing.xl
  }
}))
