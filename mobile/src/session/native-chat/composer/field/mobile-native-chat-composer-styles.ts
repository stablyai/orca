import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet } from '../../../../theme/themed-styles'
import {
  COMPOSER_CONTROL_SIZE,
  COMPOSER_LINE_HEIGHT,
  COMPOSER_PILL_INSET,
  composerInputStylesSheet
} from '../../../../components/composer-input/composer-input-styles'

/** Space above the composer box; the queue box above reaches through it. */
export const COMPOSER_INSET_TOP = 6
/** How far a box docked on the composer's top edge reaches under it, past its rounded corners. */
export const COMPOSER_TUCK = 12

/** The box's edge, top and bottom, which its eased height counts. */
export const COMPOSER_BOX_EDGE = 1
/** The pill's inset and the gap between its +, field and send slot. */
export const COMPOSER_PILL_GAP = COMPOSER_PILL_INSET
// The field's 2 pt text inset sits inside this, so its line centres on the 38 pt row.
const PILL_FIELD_TOP = COMPOSER_PILL_GAP + (COMPOSER_CONTROL_SIZE - COMPOSER_LINE_HEIGHT) / 2 - 2

export const mobileNativeChatComposerStylesSheet = themedStyleSheet((colors, scheme) => ({
  composerInset: {
    paddingHorizontal: spacing.lg,
    paddingTop: COMPOSER_INSET_TOP,
    paddingBottom: spacing.sm
  },
  // Bottom margin matches the sides, so the box sits evenly in the screen's corners.
  composerInsetCornerFit: {
    paddingHorizontal: 10,
    paddingTop: COMPOSER_INSET_TOP,
    paddingBottom: 10
  },
  // The box draws its look and holds its height; the content inside sets the padding.
  bar: { ...composerInputStylesSheet.resolve(scheme).box, padding: 0, justifyContent: 'flex-end' },
  // Wider bottom corners stay concentric with the rounded screen instead of poking into it.
  barCornerFit: {
    ...composerInputStylesSheet.resolve(scheme).box,
    padding: 0,
    justifyContent: 'flex-end',
    borderBottomLeftRadius: 34,
    borderBottomRightRadius: 34
  },
  // The controls sit on the pill's inset in both states, so expanding moves only the field.
  barContent: {
    flexShrink: 0,
    paddingTop: spacing.md,
    paddingHorizontal: COMPOSER_PILL_GAP,
    paddingBottom: COMPOSER_PILL_GAP
  },
  // Idle and empty: one row of +, the field and the send slot.
  barContentPill: { paddingTop: COMPOSER_PILL_GAP },
  pillField: {
    position: 'absolute',
    left: COMPOSER_PILL_GAP + COMPOSER_CONTROL_SIZE + COMPOSER_PILL_GAP,
    // The pill's full height, so the space above and below the field takes its taps too.
    top: 0,
    bottom: 0,
    paddingTop: PILL_FIELD_TOP,
    // Over the action row, whose leading side would otherwise take the field's taps.
    zIndex: 1
  },
  pillPlaceholder: {
    position: 'absolute',
    top: 0,
    left: 0,
    color: colors.textMuted,
    // Taps pass through to the field.
    pointerEvents: 'none'
  },
  pillActionRow: { marginTop: 0 },
  leadingExtras: { flex: 1, minWidth: 0 },
  leadingExtrasRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm
  },
  trailingControls: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  leadingControls: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  }
}))
