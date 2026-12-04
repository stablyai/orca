import { decodeHtmlEntities } from '../../shared/text/html-entities'

// Attribute text up to the tag's closing bracket; a quoted value may hold `>`.
const ATTRIBUTES = `(?:[^>"']|"[^"]*"|'[^']*')*`

// One markup token per match, leftmost first, so a tag inside a comment or quoted value is never
// read as a tag of its own: a comment, a hidden element with its contents, a start or end tag
// (exact name), or a declaration such as a doctype. A `<` not followed by a name stays text.
const MARKUP = new RegExp(
  [
    '<!--[\\s\\S]*?(?:-->|$)',
    `<(script|style|head)(?=[\\s/>])${ATTRIBUTES}>[\\s\\S]*?<\\/\\1\\s*>`,
    `<(\\/?)([a-z][^\\s/>]*)(?=[\\s/>])${ATTRIBUTES}>`,
    '<[!?][^>]*>'
  ].join('|'),
  'gi'
)

const BLOCK_END = /^(?:p|div|li|tr|h[1-6]|blockquote)$/

function markupToText(
  _tag: string,
  hidden: string | undefined,
  slash: string | undefined,
  name: string | undefined
): string {
  if (hidden || !name) {
    return ''
  }
  const tagName = name.toLowerCase()
  if (tagName === 'br') {
    return '\n'
  }
  if (slash) {
    return BLOCK_END.test(tagName) ? '\n' : ''
  }
  return tagName === 'li' ? '- ' : ''
}

// An HTML email or file as plain text: block ends become line breaks, tags go, entities are decoded.
export function htmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(MARKUP, markupToText)
      // A plain space, not U+00A0, so the line-end trim below strips it.
      .replace(/&nbsp;/gi, ' ')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
