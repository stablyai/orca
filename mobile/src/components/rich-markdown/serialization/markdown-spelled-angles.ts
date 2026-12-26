import {
  decodeMarkdownEntities,
  ENTITY,
  encodeOutsideCode,
  escapeHtml,
  escapeLiteralHtml
} from './markdown-escaping'

/** Holds how the source spelled a `<`, `>` or `&` as a reference. Written bare, it could start HTML, a comment, an autolink, a quote or another reference. */
export const SPELLED_ANGLE_ATTRIBUTE = 'data-spelled-angle'

const ANGLE_REFERENCE = /&(?:lt|gt|#0*6[02]|#x0*3[ce]);/gi

// `&amp;copy;` shows as `&copy;`; written bare it would show as ©. References the reader decodes are escaped by the writer instead.
export const ESCAPED_NAMED_REFERENCE = new RegExp(
  `&(?:amp|#0*38|#x0*26);(?=[a-z][a-z0-9]*;)(?!(?:${ENTITY});)`,
  'i'
)
const SPELLED_REFERENCE = new RegExp(
  `${ANGLE_REFERENCE.source}|${ESCAPED_NAMED_REFERENCE.source}`,
  'gi'
)

/** Text as the page shows it, each angle bracket or ampersand the source spelled as a reference marked with that spelling. */
export function spelledAngleHtml(text: string): string {
  if (!text.includes('&')) {
    return escapeHtml(text)
  }
  let html = ''
  let last = 0
  for (const reference of text.matchAll(SPELLED_REFERENCE)) {
    const spelled = escapeLiteralHtml(reference[0])
    html += `${escapeHtml(text.slice(last, reference.index))}<span ${SPELLED_ANGLE_ATTRIBUTE}="${spelled}">${escapeHtml(reference[0])}</span>`
    last = reference.index + reference[0].length
  }
  return html + escapeHtml(text.slice(last))
}

// The spellings met by the write in progress. The write holds `&\0<index>;` in place of each: text encoding leaves
// it alone, and its ends read as punctuation, like the reference that replaces it. The page drops a NUL from text.
let spellings: string[] = []
const HELD_SPELLING = /&\0(\d+);/g

/** A bracket spelled as a reference, or held for one. */
export const SPELLED_ANGLE = new RegExp(`${ANGLE_REFERENCE.source}|${HELD_SPELLING.source}`, 'i')

/** A text node's text, its character held for the reference the source spelled it with, unless edited away. */
export function holdSpelledAngle(node: Node, text: string): string {
  if (!/[<>&]/.test(text)) {
    return text
  }
  // Formatting the bracket alone puts its mark inside the span.
  const spelled = node.parentElement
    ?.closest(`[${SPELLED_ANGLE_ATTRIBUTE}]`)
    ?.getAttribute(SPELLED_ANGLE_ATTRIBUTE)
  // Text typed at either edge of the bracket can land in its span.
  const at = spelled ? text.indexOf(decodeMarkdownEntities(spelled)) : -1
  if (!spelled || at === -1) {
    return text
  }
  spellings.push(spelled)
  return `${text.slice(0, at)}&\0${spellings.length - 1};${text.slice(at + 1)}`
}

/** Runs a write and puts each held bracket back as the source spelled it, or bare in a code span, where a reference shows as typed. */
export function keepingSpelledAngles(write: () => string): string {
  const outer = spellings
  spellings = []
  try {
    const markdown = write()
    const held = spellings
    return held.length
      ? encodeOutsideCode(markdown, (plain) =>
          plain.replace(HELD_SPELLING, (_, index: string) => held[+index]!)
        ).replace(HELD_SPELLING, (_, index: string) => decodeMarkdownEntities(held[+index]!))
      : markdown
  } finally {
    spellings = outer
  }
}
