/** The size of the art, in its own points. */
export const LOGO_LINES_ART = { width: 640, height: 620 } as const
/** In the art: where its lines have faded out, and the top and bottom of the mark. */
const FADED_AT = 572
const MARK_TOP = 195
const MARK_BOTTOM = 405
const CLEAR_OF_WORDS = 26
const MAX_SCALE = 1.6

/**
 * The art ends where the words begin, and its mark stays clear of the status bar. It covers a phone's
 * width; on a wide screen it stands in the middle. Null when there is no room for a whole mark.
 */
export function placeLogoLines(wordsTop: number, screenWidth: number, statusBar: number) {
  const fitting = Math.min(wordsTop / FADED_AT, screenWidth / 430, MAX_SCALE)
  const scale = Math.max(fitting, Math.min(1, screenWidth / LOGO_LINES_ART.width))
  const width = Math.min(screenWidth, LOGO_LINES_ART.width * scale)
  const top = Math.max(wordsTop - FADED_AT * scale, statusBar + 4 - MARK_TOP * scale)
  return top + MARK_BOTTOM * scale > wordsTop - CLEAR_OF_WORDS
    ? null
    : { scale, top, left: (screenWidth - width) / 2, width, height: wordsTop - top }
}

export type LogoLinesPlace = NonNullable<ReturnType<typeof placeLogoLines>>
