import { themedStyleSheet } from '../../../../theme/themed-styles'
import type { TextVariant } from '../../../../ui/components/Text'
import { PRESS_OPACITY } from '../../../../ui/motion'
import { radii, textStyles } from '../../../../ui/theme/tokens'
import { uiColorsForScheme } from '../../../../ui/theme/use-ui-colors'

const PAPER_TEXT: Record<TextVariant, { fontSize: number; lineHeight: number }> = {
  ...textStyles,
  headline: textStyles.body,
  mono: textStyles.footnote
}

/** A Paper text style under the chat's text size; null at 1x, where the variant's class holds. */
export function zoomedText(
  variant: TextVariant,
  fontScale: number
): { fontSize: number; lineHeight: number } | null {
  if (fontScale === 1) {
    return null
  }
  const { fontSize, lineHeight } = PAPER_TEXT[variant]
  return { fontSize: fontSize * fontScale, lineHeight: lineHeight * fontScale }
}

/** A Paper text style's size and leading at any text size, for text a className can't style. */
export function paperText(
  variant: TextVariant,
  fontScale = 1
): { fontSize: number; lineHeight: number } {
  const { fontSize, lineHeight } = PAPER_TEXT[variant]
  return { fontSize: fontSize * fontScale, lineHeight: lineHeight * fontScale }
}

/** The pressed look of a transcript line or disclosure (Paper's press opacity). */
export const transcriptPressed = { opacity: PRESS_OPACITY } as const

export const TEXT_SIZE = 17
export const CHAT_PROSE_SCALE = 1.25

/** Pinch-zoomed type keeps its leading, so zoomed lines never overlap. */
export function scaledType(size: number, fontScale: number, leading = 6) {
  return { fontSize: size * fontScale, lineHeight: (size + leading) * fontScale }
}
export const MONO_SIZE = textStyles.footnote.fontSize

/** A turn line (status, tool run, thinking, live line): 32 pt tall. */
export const TURN_LINE_HEIGHT = 32
/** A turn line's 44 pt target that still lays out at 32: 6 pt of padding pulled back by the margin. */
export const turnLineHit = {
  minHeight: TURN_LINE_HEIGHT + 6 * 2,
  marginVertical: -6,
  paddingVertical: 6
} as const
/** Half the 20 pt gap a chat's turn line keeps its hairline centred in. */
export const HALF_RULE_GAP = 20 / 2
/** Every glyph line's glyph centres in this slot at the prose edge (a room's 24 pt face fills it)... */
export const TRANSCRIPT_GLYPH_SLOT = 24
/** ...and its words start this far past the edge, so every line shares one text column. */
export const TRANSCRIPT_TEXT_INDENT = TRANSCRIPT_GLYPH_SLOT + 8

// Kept for screens outside the transcript that still draw a message's row, bubble and meta line.
export const stylesSheet = themedStyleSheet((_colors, scheme) => {
  const colors = uiColorsForScheme(scheme)
  return {
    row: {
      paddingHorizontal: 16,
      paddingVertical: 8
    },
    rowUser: {
      alignItems: 'flex-end'
    },
    userBubble: {
      maxWidth: '88%',
      backgroundColor: colors.fill,
      borderWidth: 1,
      borderColor: colors.separator,
      borderRadius: radii.lg,
      paddingHorizontal: 12,
      paddingVertical: 8
    },
    meta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8
    }
  }
})
