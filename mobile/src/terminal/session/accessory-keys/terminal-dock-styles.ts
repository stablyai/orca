import { StyleSheet } from 'react-native'
import { feedback, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../theme/themed-styles'
import { composerInputStylesSheet } from '../../../components/composer-input/composer-input-styles'

const KEY_HEIGHT = 32
const KEY_ROW_HEIGHT = 46
const KEY_GAP = spacing.sm
// The phone's fixed bar: each key's touch box is the key itself, with no hit slop to overlap.
export const PHONE_BAR_KEY_SIZE = 48
export const PHONE_BAR_KEY_PADDING = spacing.sm
// The bar's keys line up with the composer pill below them (x = 12).
export const PHONE_BAR_PADDING = spacing.md
export const PHONE_BAR_GAP = KEY_GAP
export const PHONE_DOCK_PADDING = spacing.sm
export const PHONE_DOCK_SHORTCUT_COLUMNS = 3
export const PHONE_DOCK_HEADING_HEIGHT = 20
export const PHONE_DOCK_HEADING_GAP = spacing.xs
export const PHONE_DOCK_BORDER_WIDTH = 1
export const TERMINAL_KEY_FONT_SIZE = 13
// One key holds all four arrows, so they fit on screen next to Esc, Tab, Ctrl and Alt.
const ARROW_SEGMENT_WIDTH = 28
const KEY_RADIUS = radii.control
// The smart group wraps its keys with this much room on each side, inside the same row.
const SMART_GROUP_INSET = spacing.xs

/** An arrow segment's touch box: the row's height, and halfway into the gap on the cluster's ends. */
export const TERMINAL_ARROW_HIT_SLOP = {
  top: (KEY_ROW_HEIGHT - KEY_HEIGHT) / 2,
  bottom: (KEY_ROW_HEIGHT - KEY_HEIGHT) / 2
} as const

/** Grows each 32 pt key to the row's height and halfway into its neighbours' gaps. */
export const TERMINAL_KEY_HIT_SLOP = {
  top: (KEY_ROW_HEIGHT - KEY_HEIGHT) / 2,
  bottom: (KEY_ROW_HEIGHT - KEY_HEIGHT) / 2,
  left: KEY_GAP / 2,
  right: KEY_GAP / 2
} as const

const key = {
  height: KEY_HEIGHT,
  minWidth: 34,
  paddingHorizontal: 9,
  borderRadius: KEY_RADIUS,
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5
} as const

// The chat composer's bottom on the session ground: the keys sit above the same pill, with no bar.
export const terminalDockStylesSheet = themedStyleSheet((colors, scheme) => ({
  dock: {
    zIndex: 20,
    paddingTop: spacing.xsm,
    backgroundColor: colors.chatCanvas
  },
  inputBar: {
    ...composerInputStylesSheet.resolve(scheme).pillBox,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm
  },
  keyRow: {
    height: KEY_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: KEY_GAP,
    paddingHorizontal: spacing.md,
    marginBottom: spacing.xs
  },
  keyScroll: {
    flex: 1,
    minWidth: 0
  },
  phoneBar: {
    height: PHONE_BAR_KEY_SIZE + spacing.sm,
    paddingHorizontal: PHONE_BAR_PADDING,
    // On a phone too narrow for ⌫, it shows clipped for the first frame, before the bar is measured.
    overflow: 'hidden'
  },
  // Every bar key looks alike and shares the spare width, so Enter stays as compact as its neighbours.
  phoneBarKey: {
    height: PHONE_BAR_KEY_SIZE,
    minWidth: PHONE_BAR_KEY_SIZE,
    paddingHorizontal: PHONE_BAR_KEY_PADDING,
    flexGrow: 1
  },
  // Enter's word gives way down to a full-size key when even five keys run out of room.
  phoneBarWord: {
    flexShrink: 1
  },
  // The menu key's faint outline, the composer's border, sets it apart from the keys it opens.
  phoneBarMore: {
    borderColor: colors.composerBorder
  },
  // While its keys are open: the picked-segment fill and a 3:1 edge, apart from a held modifier's.
  phoneBarMoreOpen: {
    backgroundColor: colors.translucentFill,
    borderColor: colors.inputBorder
  },
  // Enter's hidden copy, laid out at full width so the bar can tell whether ⌫ fits.
  phoneBarMeasure: {
    position: 'absolute',
    left: 0,
    top: 0,
    opacity: 0
  },
  phoneBarLabel: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600'
  },
  // The scrolling row inside ⋯ on the phone keeps the sheet's inset, without the dock's gap above the pill.
  sheetKeyRow: {
    paddingHorizontal: spacing.sm,
    marginBottom: 0
  },
  keyScrollContent: {
    alignItems: 'center',
    gap: KEY_GAP,
    paddingVertical: (KEY_ROW_HEIGHT - KEY_HEIGHT) / 2
  },
  key: {
    ...key,
    backgroundColor: colors.bgRaised
  },
  arrowCluster: {
    height: KEY_HEIGHT,
    flexDirection: 'row',
    borderRadius: KEY_RADIUS,
    backgroundColor: colors.bgRaised,
    overflow: 'hidden'
  },
  arrowKey: {
    width: ARROW_SEGMENT_WIDTH,
    height: KEY_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  arrowKeyDivided: {
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.translucentFill
  },
  arrowKeyPressed: {
    backgroundColor: colors.translucentFill
  },
  // The user's own keys from Settings, told apart from the built-in ones.
  customKey: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder
  },
  keyText: {
    color: colors.textPrimary,
    fontSize: TERMINAL_KEY_FONT_SIZE,
    fontWeight: '500',
    fontFamily: typography.monoFamily
  },
  keyPressed: {
    opacity: feedback.pressedOpacity
  },
  // A Shift, Ctrl or Alt latch armed for the next key, and one locked on (the Duo rail's look).
  // A border on every latch, so arming one doesn't widen it.
  keyLatch: {
    borderWidth: 1,
    borderColor: 'transparent'
  },
  keyLatched: {
    borderColor: colors.textPrimary
  },
  keyLocked: {
    backgroundColor: colors.textPrimary
  },
  keyTextLocked: {
    color: colors.bgBase
  },
  smartGroup: {
    height: KEY_HEIGHT + SMART_GROUP_INSET * 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SMART_GROUP_INSET,
    paddingLeft: spacing.sm,
    paddingRight: SMART_GROUP_INSET,
    borderRadius: KEY_RADIUS + SMART_GROUP_INSET,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    backgroundColor: colors.composerSurface
  },
  smartDivider: {
    width: StyleSheet.hairlineWidth,
    height: KEY_HEIGHT - spacing.sm,
    backgroundColor: colors.translucentFill
  },
  smartKeyStack: {
    alignItems: 'center'
  },
  smartKeyWord: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  smartKeyCombo: {
    color: colors.textSecondary,
    fontSize: 10,
    fontFamily: typography.monoFamily
  },
  // The prompt's accept key, in the app's filled primary.
  smartKeyPrimary: {
    backgroundColor: colors.surfaceBright
  },
  smartKeyPrimaryText: {
    color: colors.bgBase
  },
  ghostKey: {
    ...key,
    backgroundColor: 'transparent'
  },
  ghostKeyText: {
    color: colors.textSecondary
  },
  disabled: {
    opacity: feedback.disabledOpacity
  },
  phoneDock: {
    borderTopWidth: PHONE_DOCK_BORDER_WIDTH,
    borderTopColor: colors.borderSubtle,
    backgroundColor: colors.bgBase
  },
  phoneDockShortcuts: {
    padding: PHONE_DOCK_PADDING,
    flexShrink: 0
  },
  phoneDockShortcutKey: {
    height: PHONE_BAR_KEY_SIZE,
    paddingHorizontal: spacing.xs
  },
  phoneDockContent: {
    gap: spacing.md,
    padding: PHONE_DOCK_PADDING
  },
  phoneDockHeading: {
    height: PHONE_DOCK_HEADING_HEIGHT,
    lineHeight: PHONE_DOCK_HEADING_HEIGHT,
    includeFontPadding: false,
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    fontWeight: '600',
    marginBottom: PHONE_DOCK_HEADING_GAP
  },
  phoneDockGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: KEY_GAP
  },
  // A full-size key that grows with its label at a large text size rather than cutting it short.
  phoneDockKey: {
    height: 'auto',
    minHeight: PHONE_BAR_KEY_SIZE,
    minWidth: PHONE_BAR_KEY_SIZE,
    paddingVertical: spacing.xs,
    borderWidth: 1,
    borderColor: colors.inputBorder
  },
  phoneDockKeyText: {
    textAlign: 'center'
  },
  phoneDockCustomKeyText: {
    flexShrink: 1,
    minWidth: 0
  },
  phoneDockKeyFocused: {
    outlineColor: colors.accentBlue,
    outlineStyle: 'solid',
    outlineWidth: 2,
    outlineOffset: -2
  },
  // The agent's keys keep their capsule but wrap, at full size, in the open keys.
  phoneDockSmartGroup: {
    height: 'auto',
    flexWrap: 'wrap',
    alignSelf: 'flex-start',
    paddingVertical: SMART_GROUP_INSET
  },
  sheetContent: {
    paddingBottom: spacing.lg
  },
  sheetKey: {
    backgroundColor: colors.sheetGroup
  },
  sheetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: KEY_GAP
  }
}))
