import { GLASS_ON, glassSurface } from '../../../../components/glass/glass-surface'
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
/** The field's 2 pt text inset sits inside this, so its line centres on the 38 pt row at any system text size. */
export const pillFieldTop = (textScale: number) =>
  Math.max(
    0,
    COMPOSER_PILL_GAP + (COMPOSER_CONTROL_SIZE - COMPOSER_LINE_HEIGHT * textScale) / 2 - 2
  )

export const mobileNativeChatComposerStylesSheet = themedStyleSheet((colors, scheme) => ({
  composerInset: {
    paddingHorizontal: spacing.lg,
    paddingTop: COMPOSER_INSET_TOP,
    paddingBottom: spacing.sm
  },
  // The box draws its look and holds its height; the content inside sets the padding.
  bar: {
    ...composerInputStylesSheet.resolve(scheme).box,
    ...glassSurface('composer', scheme, {}),
    padding: 0,
    justifyContent: 'flex-end',
    // Glass draws its own rim; the edge stays, since the eased height counts it.
    borderWidth: COMPOSER_BOX_EDGE,
    ...(GLASS_ON && { borderColor: 'transparent' })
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
  // Send left for the side strip, so the mic ends the row alone.
  trailingControlsBesideRail: { gap: 0 },
  leadingControls: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  }
}))
