import { typography } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'
import { PRESS_OPACITY } from '../../ui/motion'
import { fontWeights, radii, textStyles, type UiColors } from '../../ui/theme/tokens'
import { uiColorsForScheme } from '../../ui/theme/use-ui-colors'

// A style sheet, not classes: dozens of screens compose these entries with their own styles. Values
// are Paper's (TextField, IconButton, Button), read per scheme from the design-system tokens.

/** Round controls on an action row: attach, mic, Send/Stop (Paper IconButton, 44). */
export const COMPOSER_CONTROL_SIZE = 44
/** Grows a round control to a 44 pt touch box without crossing the action row's 8 pt gap. */
export const COMPOSER_CONTROL_HIT_SLOP = (44 - COMPOSER_CONTROL_SIZE) / 2
/** A round control in a one-line box: Paper's compact control height. */
export const COMPOSER_COMPACT_CONTROL_SIZE = 32
export const COMPOSER_COMPACT_CONTROL_HIT_SLOP = (44 - COMPOSER_COMPACT_CONTROL_SIZE) / 2
// Every input uses Paper's body (17/22), which also keeps the page above iOS's 16px focus-zoom floor.
export const COMPOSER_TEXT_SIZE = textStyles.body.fontSize
export const COMPOSER_LINE_HEIGHT = textStyles.body.lineHeight
export const MESSAGE_PADDING_VERTICAL = 2
export const MESSAGE_PADDING_HORIZONTAL = 6
export const MESSAGE_MIN_HEIGHT = 30
/** The message text's height for this many lines, its own padding included. */
export const linesHeight = (lines: number) =>
  lines * COMPOSER_LINE_HEIGHT + 2 * MESSAGE_PADDING_VERTICAL
// A box with no controls is a form field: it opens a few lines tall so it reads as room to write.
export const FORM_MESSAGE_MIN_HEIGHT = linesHeight(3)
// Seven whole lines, the text's own padding included, so the seventh is not cut.
export const MESSAGE_MAX_HEIGHT = linesHeight(7)
export const FIELD_MIN_HEIGHT = 44
/** The composer pill's inset: its round controls sit this far inside the box's 1 pt edge, and this far apart. */
export const COMPOSER_PILL_INSET = 8
const COMPOSER_EDGE = 1
/** A field is Paper's TextField control (44), or a row of a grouped list at ListRow's 44. */
export const FIELD_ROW_HEIGHT = 44
const FIELD_ROW_INSET = 16
// Paper TextArea: 12 above and below, 16 across; the message text pads itself 6 across and 2 down.
const FIELD_ROWS_PADDING = {
  paddingHorizontal: FIELD_ROW_INSET - MESSAGE_PADDING_HORIZONTAL,
  paddingVertical: 12 - MESSAGE_PADDING_VERTICAL
} as const

const pillControl = {
  borderRadius: 9999,
  alignItems: 'center',
  justifyContent: 'center'
} as const

const roundControl = {
  ...pillControl,
  width: COMPOSER_CONTROL_SIZE,
  height: COMPOSER_CONTROL_SIZE
} as const

const labelControl = {
  ...pillControl,
  flexShrink: 1,
  minWidth: COMPOSER_CONTROL_SIZE,
  minHeight: COMPOSER_CONTROL_SIZE
} as const

// A field on its own is Paper's TextField control: fill, radius md, no edge.
// A function, so the fill is read per theme inside the themed sheet.
const groupOfOne = (colors: UiColors) =>
  ({
    borderWidth: 0,
    borderRadius: radii.md,
    // The circular curve Paper draws, not the sheet's default continuous one.
    borderCurve: 'circular',
    backgroundColor: colors.fill
  }) as const

// The caret is the only focus sign, so the browser's own ring is dropped.
const noOwnRing = { outlineWidth: 0 } as const

// The chat composer's look, shared by every text input so they cannot drift apart; plain fields are grouped rows.
export const composerInputStylesSheet = themedStyleSheet((_palette, scheme) => {
  const colors = uiColorsForScheme(scheme)
  return {
    box: {
      borderWidth: COMPOSER_EDGE,
      borderColor: colors.separator,
      backgroundColor: colors.card,
      padding: 12,
      borderRadius: radii.xl,
      borderCurve: 'circular'
    },
    // A one-line composer: the chat's idle pill, its round controls inside at the pill's inset.
    pillBox: {
      borderWidth: COMPOSER_EDGE,
      borderColor: colors.separator,
      backgroundColor: colors.card,
      borderRadius: radii.xl,
      borderCurve: 'circular',
      minHeight: COMPOSER_CONTROL_SIZE + 2 * (COMPOSER_PILL_INSET + COMPOSER_EDGE),
      padding: COMPOSER_PILL_INSET,
      flexDirection: 'row',
      alignItems: 'center',
      gap: COMPOSER_PILL_INSET
    },
    // The pill's own field draws nothing; its text starts where the chat pill's placeholder does.
    pillField: {
      flex: 1,
      minWidth: 0,
      minHeight: COMPOSER_CONTROL_SIZE,
      borderRadius: 0,
      backgroundColor: 'transparent',
      paddingHorizontal: MESSAGE_PADDING_HORIZONTAL
    },
    formBox: {
      ...groupOfOne(colors),
      ...FIELD_ROWS_PADDING
    },
    fieldInput: {
      ...groupOfOne(colors),
      ...noOwnRing,
      fontSize: COMPOSER_TEXT_SIZE,
      color: colors.foreground
    },
    inlineBox: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 4,
      borderRadius: 9999,
      paddingVertical: 4,
      paddingLeft: 12,
      paddingRight: 4
    },
    inlineText: {
      flex: 1,
      paddingVertical: (COMPOSER_CONTROL_SIZE - MESSAGE_MIN_HEIGHT) / 2
    },
    inlineActions: {
      marginTop: 0
    },
    formText: {
      ...noOwnRing,
      minHeight: FORM_MESSAGE_MIN_HEIGHT
    },
    messageText: {
      width: '100%',
      minHeight: MESSAGE_MIN_HEIGHT,
      maxHeight: MESSAGE_MAX_HEIGHT,
      fontSize: COMPOSER_TEXT_SIZE,
      lineHeight: COMPOSER_LINE_HEIGHT,
      color: colors.foreground,
      paddingHorizontal: MESSAGE_PADDING_HORIZONTAL,
      paddingTop: MESSAGE_PADDING_VERTICAL,
      paddingBottom: MESSAGE_PADDING_VERTICAL
    },
    actionRow: {
      marginTop: 8,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8
    },
    actionSpacer: {
      flex: 1
    },
    // Paper IconButton tonal.
    controlButton: {
      ...roundControl,
      backgroundColor: colors.fill
    },
    ghostButton: {
      ...roundControl
    },
    // Paper IconButton filled: the one primary.
    sendButton: {
      ...roundControl,
      backgroundColor: colors.primary
    },
    compactSendButton: {
      width: COMPOSER_COMPACT_CONTROL_SIZE,
      height: COMPOSER_COMPACT_CONTROL_SIZE
    },
    // Paper's disabled filled control: the soft fill, a faint glyph.
    sendButtonDisabled: {
      backgroundColor: colors.fill
    },
    // Save and Cancel hug their translated label and truncate only when the row runs out (Paper Button md).
    sendLabelButton: {
      ...labelControl,
      paddingHorizontal: 16,
      backgroundColor: colors.primary
    },
    // Unframed, so a small inset is enough and leaves a long label more room.
    ghostLabelButton: {
      ...labelControl,
      paddingHorizontal: 4
    },
    // Paper's pressed button opacity.
    pressed: {
      opacity: PRESS_OPACITY
    },
    field: {
      ...groupOfOne(colors),
      minHeight: FIELD_ROW_HEIGHT,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: FIELD_ROW_INSET
    },
    // Paper's field fill is translucent, so it reads on any surface; kept for callers that ask for it.
    filledFill: {
      backgroundColor: colors.fill
    },
    filledField: {
      minHeight: FIELD_MIN_HEIGHT,
      borderRadius: radii.md,
      borderCurve: 'circular',
      backgroundColor: colors.fill,
      paddingHorizontal: FIELD_ROW_INSET
    },
    // Paper TextField focused: a 2 pt brand ring that takes 2 of the inset, so the text never moves.
    focusedField: {
      borderWidth: 2,
      borderColor: colors.brandRing,
      paddingHorizontal: FIELD_ROW_INSET - 2
    },
    fieldText: {
      ...noOwnRing,
      // On web an unpositioned input paints under TextField's absolute focus backdrop.
      position: 'relative',
      flex: 1,
      minWidth: 0,
      alignSelf: 'stretch',
      padding: 0,
      margin: 0,
      fontSize: COMPOSER_TEXT_SIZE,
      color: colors.foreground,
      includeFontPadding: false,
      textAlignVertical: 'center'
    },
    // A labelled field reads like a ListRow: the label where its title sits, the text after it.
    labelledField: {
      gap: 12
    },
    // Where a ListRow's body title sits.
    fieldLabel: {
      minWidth: 72,
      color: colors.foreground,
      ...textStyles.body,
      fontWeight: fontWeights.regular.native
    },
    mono: {
      fontFamily: typography.monoFamily
    },
    // A locked control a caller styles itself: the Paper Switch's 50% dim.
    disabled: {
      opacity: 0.5
    },
    // Paper dims a disabled field's text to faint, fill unchanged.
    disabledText: {
      color: colors.faintForeground
    }
  }
})

// A field inside a ListGroup: the group draws the fill, radius and hairlines, so the field draws none.
const unframed = {
  borderWidth: 0,
  borderRadius: 0,
  backgroundColor: 'transparent'
} as const

export const groupFieldStylesSheet = themedStyleSheet(() => ({
  line: { ...unframed, minHeight: FIELD_ROW_HEIGHT, paddingHorizontal: FIELD_ROW_INSET },
  lines: { ...unframed, ...FIELD_ROWS_PADDING },
  // A form's first group under its SheetHeader.
  underHeader: { marginTop: 8 }
}))
