import { LOGO_LINES_ART } from './LogoLines'

/** In the art: where its lines have faded out, and the top and bottom of the mark. */
const FADED_AT = 572
const MARK_TOP = 195
const MARK_BOTTOM = 405
const CLEAR_OF_WORDS = 26

/**
 * The art ends where the words begin and covers the width; its mark stays clear of the status bar.
 * Null when large text leaves no room for a whole mark.
 */
export function placeLogoLines(wordsTop: number, width: number, statusBar: number) {
  const scale = Math.max(Math.min(wordsTop / FADED_AT, width / 430), width / LOGO_LINES_ART.width)
  const top = Math.max(wordsTop - FADED_AT * scale, statusBar + 4 - MARK_TOP * scale)
  return top + MARK_BOTTOM * scale > wordsTop - CLEAR_OF_WORDS
    ? null
    : { scale, top, height: wordsTop - top }
}
