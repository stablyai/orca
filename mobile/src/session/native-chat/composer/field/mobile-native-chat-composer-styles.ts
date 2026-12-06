import { controlHeights } from '../../../../ui/theme/tokens'

/** Space above the composer box; the queue box above reaches through it. */
export const COMPOSER_INSET_TOP = 6
/** How far a box docked on the composer's top edge reaches under it, past its rounded corners. */
export const COMPOSER_TUCK = 12

/** The pill's inset and the gap between its +, field and send slot. */
export const COMPOSER_PILL_GAP = 8
/** The composer's round controls are Paper IconButtons: 44. */
export const COMPOSER_CONTROL = controlHeights.default
/** The field's text line (Paper body 17/22). */
export const COMPOSER_TEXT_LINE = 22
// The field's 2 pt text inset sits inside this, so its line centres on the 44 pt row.
export const COMPOSER_PILL_FIELD_TOP =
  COMPOSER_PILL_GAP + (COMPOSER_CONTROL - COMPOSER_TEXT_LINE) / 2 - 2
export const COMPOSER_PILL_FIELD_LEFT = COMPOSER_PILL_GAP + COMPOSER_CONTROL + COMPOSER_PILL_GAP

/** The composer box: the chat ground's card surface, 1 pt separator edge, Paper's 28 corner. */
export const COMPOSER_BOX_CLASS = 'overflow-hidden rounded-xl border border-separator bg-card'

/** The message text: body 17/22, inset 6 across and 2 down; the field caps its own height. Colour comes with it. */
export const COMPOSER_MESSAGE_TEXT_CLASS =
  'w-full min-h-[30px] px-1.5 py-0.5 text-body font-regular'
