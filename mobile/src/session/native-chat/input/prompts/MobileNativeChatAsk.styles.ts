import { Platform, StyleSheet } from 'react-native'
import { radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'
import { LIST_ROW_PADDING } from '../../../../components/list/ListGroup'

const MIN_TOUCH_TARGET = 44
export const ASK_CARD_PADDING = spacing.md
/** The radio, and the asker's face above it, in one slot so their centres line up. */
export const PROMPT_CARD_MARK_SLOT = 20
/** Where a row's text starts inside the group, and its hairline with it. */
export const PROMPT_CARD_TEXT_INSET = LIST_ROW_PADDING + PROMPT_CARD_MARK_SLOT + spacing.md
const FOOTER_HEIGHT = 36

// One card for every question and approval: a title row, one inset group of rows, Not now (+ Send).
export const mobileNativeChatAskStylesSheet = themedStyleSheet((colors) => ({
  // Floats where the composer was, at the composer's inset.
  card: {
    flexShrink: 1,
    minHeight: 0,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.xsm,
    backgroundColor: colors.composerSurface,
    borderRadius: radii.floating,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.floatingCardBorder,
    overflow: 'hidden'
  },
  tabs: {
    flexGrow: 0,
    paddingTop: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.separator
  },
  // The scroll view brings the side padding.
  tabsInScroll: { marginHorizontal: 0, marginTop: 0 },
  tabsContent: {
    paddingHorizontal: ASK_CARD_PADDING,
    gap: spacing.xs,
    alignItems: 'center'
  },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 36,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent'
  },
  tabActive: {
    borderBottomColor: colors.textPrimary
  },
  tabText: {
    ...type.buttonCompact,
    color: colors.textSecondary
  },
  tabTextActive: {
    color: colors.textPrimary
  },
  scroll: {
    paddingHorizontal: ASK_CARD_PADDING
  },
  // The question starts on the rows' radio edge.
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    minHeight: 32,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.xsm
  },
  titleRowFlush: {
    minHeight: 24,
    gap: spacing.sm,
    paddingHorizontal: 0,
    paddingVertical: 0
  },
  // The card's top padding, inside what holds still, so no row shows above it.
  pinnedTitle: {
    paddingTop: ASK_CARD_PADDING,
    zIndex: 1,
    backgroundColor: colors.composerSurface,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes this CSS value through; web only.
    ...Platform.select({ web: { position: 'sticky' as 'relative' } })
  },
  titleText: { flex: 1 },
  // 44×44 touch target aligned with the title's first line; mirrors the strip's expand chevron.
  foldButton: {
    width: MIN_TOUCH_TARGET,
    height: MIN_TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    marginVertical: (type.rowTitle.lineHeight - MIN_TOUCH_TARGET) / 2,
    marginStart: -spacing.sm,
    marginEnd: -(MIN_TOUCH_TARGET - 16) / 2
  },
  // Over foldButton: the box ends where the fold chevron's begins.
  cancelButton: { marginEnd: -(spacing.md - spacing.sm) },
  title: {
    ...type.rowTitle,
    fontWeight: '600',
    color: colors.textPrimary
  },
  group: {
    marginTop: spacing.sm,
    borderRadius: radii.surface,
    // The mock's group colour in both schemes: sheetGroup is white in light, the card's own colour.
    backgroundColor: colors.bgRaised,
    overflow: 'hidden'
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 48,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.sm
  },
  rowTwoLine: { minHeight: 60 },
  rowBody: { flex: 1, minWidth: 0, gap: spacing.xxs },
  rowTitle: {
    ...type.rowTitle,
    fontWeight: '500',
    color: colors.textPrimary
  },
  rowTitleDestructive: { color: colors.statusRed },
  rowSubtitle: {
    ...type.rowSubtitle,
    color: colors.textSecondary
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  // Off a sheet, a field takes the translucent grey that reads on any surface (composer-input's filledFill).
  // Keep it borderless with the group's radius even when actions sit below, avoiding an extra hairline inside the card.
  other: {
    marginTop: spacing.sm,
    borderWidth: 0,
    borderRadius: radii.surface,
    backgroundColor: colors.translucentFill
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: FOOTER_HEIGHT + ASK_CARD_PADDING,
    marginTop: spacing.md,
    // Not now sits on the title and radio edge.
    paddingLeft: ASK_CARD_PADDING + LIST_ROW_PADDING,
    paddingRight: ASK_CARD_PADDING,
    paddingBottom: ASK_CARD_PADDING,
    gap: spacing.sm
  },
  // Not now with the count beside it, or under it when the words leave no room.
  footerStart: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.sm
  },
  footerWords: { marginRight: 'auto' },
  // 44×44 minimum touch target, centred vertically in the 36 pt bar.
  notNow: {
    marginRight: 'auto',
    minWidth: MIN_TOUCH_TARGET,
    minHeight: MIN_TOUCH_TARGET,
    marginVertical: (FOOTER_HEIGHT - MIN_TOUCH_TARGET) / 2,
    alignItems: 'flex-start',
    justifyContent: 'center'
  },
  notNowText: {
    ...type.button,
    color: colors.textSecondary
  },
  // Ends the agent's turn, so it reads as the destructive action it is.
  stopText: { color: colors.statusRed },
  progress: {
    ...type.meta,
    flexShrink: 1,
    textAlign: 'center',
    color: colors.textSecondary
  },
  // A failed answer, quiet in the bar rather than a banner over the card.
  notice: {
    ...type.meta,
    flexShrink: 1,
    textAlign: 'center',
    color: colors.statusRed
  },
  // Stays at the bar's end when nothing sits before it.
  confirm: {
    marginLeft: 'auto'
  },
  // 44 tall to the touch, centred in the 36 pt bar.
  sendTarget: {
    minHeight: MIN_TOUCH_TARGET,
    marginVertical: (FOOTER_HEIGHT - MIN_TOUCH_TARGET) / 2,
    justifyContent: 'center'
  },
  // Grows with large text rather than clipping it.
  next: {
    minHeight: FOOTER_HEIGHT,
    paddingVertical: spacing.xsm,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.surfaceBright,
    backgroundColor: colors.surfaceBright
  },
  // An outline, not a grey fill: Skip is a real choice and must not read as disabled.
  nextSkip: {
    backgroundColor: 'transparent',
    borderColor: colors.choiceBorder
  },
  nextText: {
    ...type.button,
    color: colors.bgBase
  },
  nextSkipText: {
    color: colors.textPrimary
  }
}))
