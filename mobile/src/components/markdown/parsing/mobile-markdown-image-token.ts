// A document's `<img>` waits out HTML normalization as a token (see mobile-markdown-html-images).
export const IMAGE_TOKEN_PREFIX = 'ORCA_MD_IMAGE_'
const HEADING_BREAK_TOKEN = 'ORCA_MD_HEADING_BR'

/** A heading's inner HTML on one line, as the browser draws source line breaks: a logo on its own
 *  line still heads the title. Under a document's logo a `<br>` is kept through normalization, so
 *  the title stays in the heading on the next line; elsewhere it ends the heading, as before. */
export function headingLine(inner: string): string {
  const line = inner.replace(/\s*\n\s*/g, ' ')
  return line.includes(IMAGE_TOKEN_PREFIX)
    ? line.replace(/<br\s*\/?>/gi, HEADING_BREAK_TOKEN)
    : line
}

/** Normalized text with the breaks `headingLine` kept put back as `<br>`. */
export const withHeadingBreaks = (text: string): string =>
  text.replaceAll(HEADING_BREAK_TOKEN, '<br>')
