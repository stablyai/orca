import { decodeHtmlEntities } from '#shared/text/html-entities'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import { parseHtmlAttributes } from '../network/page-metadata/html-head-tags'

// Attribute text up to the tag's closing bracket. A quote opens a value only right after `=`, and
// only when its closing quote follows, so `it's` in an unquoted value is plain text and a quoted
// value may hold `>` or a `<` that cannot start markup. There is exactly one way to read any
// attribute text, and no tag spans a `<` where a match could start, so a failed match never
// rescans past the next possible tag and the whole pass stays linear.
const NOT_MARKUP_START = '<(?![a-z/!?])'
const QUOTED_VALUE = `\\s*(?:"(?:[^"<]|${NOT_MARKUP_START})*"|'(?:[^'<]|${NOT_MARKUP_START})*')`
const ATTRIBUTES = `(?:[^<>=]|=(?:${QUOTED_VALUE}|(?!${QUOTED_VALUE})))*`

// One markup token per match, leftmost first, so a tag inside a comment or quoted value is never
// read as a tag of its own: a comment, a start or end tag (exact name), or a declaration such as a
// doctype. A `<` not followed by a name stays text.
const MARKUP = new RegExp(
  [
    '<!--[\\s\\S]*?(?:-->|$)',
    `<(\\/?)([a-z][^\\s/<>]*)(?=[\\s/>])${ATTRIBUTES}>`,
    '<[!?][^<>]*>'
  ].join('|'),
  'gi'
)

// Elements whose contents are never shown as message text.
const HIDDEN_CLOSERS: Readonly<Record<string, RegExp>> = {
  script: /<\/script\s*>/gi,
  style: /<\/style\s*>/gi,
  head: /<\/head\s*>/gi
}

const BLOCK_END = /^(?:p|div|li|tr|h[1-6]|blockquote)$/

// Other elements a browser shows on lines of their own. Unlike the ones above, they add no blank line.
const OWN_LINE =
  /^(?:address|article|aside|caption|center|dd|details|dl|dt|fieldset|figcaption|figure|footer|form|header|main|nav|pre|section|summary|table)$/

// Only end tags up to a cell edge on the same source line, where a line break would split the row.
const CELL_ENDS_NEXT = /^(?:[ \t]*<\/[a-z][^<>]*>)*?[ \t]*<\/?t[dh][\s>]/i

function tagToText(tagName: string, isEndTag: boolean): string {
  if (tagName === 'br' || tagName === 'hr') {
    return '\n'
  }
  if (tagName === 'td' || tagName === 'th') {
    // NUL marks a cell edge until entities are decoded, so htmlToText can space cells apart only
    // between visible text. Mail text has no use for NUL, so a NUL in the message reads the same way.
    return '\0'
  }
  if (isEndTag) {
    return BLOCK_END.test(tagName) ? '\n' : ''
  }
  return tagName === 'li' ? '- ' : ''
}

// A plain space, not U+00A0, so the line-end trim in htmlToText strips it.
const decodeText = (text: string): string => decodeHtmlEntities(text.replace(/&nbsp;/gi, ' '))

// Room for a long signed confirmation link; an address over it is cut and ends in `…`.
const MAX_ADDRESS_LENGTH = 4096

// Where an `<a>` tag leads outside the message, written as a browser would request it. Spaces,
// controls and invisible or bidi characters are escaped, so an address cannot fake text around it.
function linkAddress(rawHref: string): string | undefined {
  const href = decodeHtmlEntities(rawHref)
    .replace(/[\t\n\r]/g, '')
    .trim()
  if (!/^(?:https?:\/\/|mailto:)\S/i.test(href)) {
    return undefined
  }
  // Escaping only lengthens, so one character over the limit is enough to tell that it is cut.
  const address = href
    .slice(0, MAX_ADDRESS_LENGTH + 1)
    .replace(/[\p{Cc}\p{Cf}\p{Z}]+/gu, encodeURIComponent)
  return ellipsizeCodeUnits(address, MAX_ADDRESS_LENGTH)
}

function comparableAddress(value: string): string {
  // URL parsing would also rewrite spaces and line breaks in the displayed label.
  const match = /^((?:https?:\/\/)?)([^/?#@\\\s]+)(?=[/?#]|$)/i.exec(value)
  if (!match) {
    return value
  }
  const [origin, scheme] = match
  const rest = value.slice(origin.length)
  return (scheme ? origin.toLowerCase() : origin) + (rest === '/' ? '' : rest)
}

function labelMatchesAddress(label: string, address: string): boolean {
  if (/^mailto:/i.test(address)) {
    return label.replace(/^mailto:/i, '') === address.slice('mailto:'.length)
  }
  const scheme = /^https?:\/\//i
  const target = scheme.test(label) ? address : address.replace(scheme, '')
  return comparableAddress(label) === comparableAddress(target)
}

// `label (address)`; a label that shows no words, such as a bare logo, or is the address stays alone.
function linkText(label: string, address: string): string {
  const words = label.replace(/(?<![\s\0])[\s\0]+$/, '')
  if (!words || labelMatchesAddress(words.replaceAll('\0', '').trim(), address)) {
    return label
  }
  return `${words} (${address})${label.slice(words.length)}`
}

// Text between two `<a>` or `</a>` tags, not decoded yet; a link's label if the first set an `href`.
type TextRun = { text: string; href: string }

// Line breaks and tabs in an attribute, typed or as references, so one alt text stays on one line.
const ENCODED_SPACE_RUN = /(?:\s|&#(?:0*(?:9|10|13)|x0*[9ad]);)+/gi
// Closing punctuation and spaces follow a picture directly; words get a space.
const STARTS_APART = /^[^\s.,:;!?)]/
const INVISIBLE_SIZE = /^\s*[01](?:px)?\s*$/i

// Spaces that show nothing at a line's edge, typed or as references. `&nbsp;` does show.
const COLLAPSIBLE = /^(?:[ \t\r\n]|&#(?:0*(?:9|10|13|32)|x0*(?:9|a|d|20));)*$/i
const SOURCE_LINE_BREAK = /^[ \t\r]*\n/
// HTML drops only a line break right after `<pre>`; spaces before it are shown.
const PRE_LINE_BREAK = /^\r?\n/

// The alt text mail apps show without the picture, not decoded yet; none for a tracking pixel.
function imageText(tag: string): string {
  const attributes = parseHtmlAttributes(tag.slice('<img'.length, -1))
  const words = attributes.get('alt')?.replace(ENCODED_SPACE_RUN, ' ').trim()
  const isInvisible = ['width', 'height'].some((side) =>
    INVISIBLE_SIZE.test(attributes.get(side) ?? '')
  )
  return words && !isInvisible && decodeText(words).trim() ? words : ''
}

const spacedFromImage = (text: string, afterImage: boolean): string =>
  afterImage && STARTS_APART.test(decodeText(text)) ? ` ${text}` : text

function readTextRuns(html: string): TextRun[] {
  const markup = new RegExp(MARKUP)
  const runs: TextRun[] = []
  let text = ''
  let href = ''
  // A hidden element with no end tag left keeps its text, and later ones skip the search.
  const unclosed = new Set<string>()
  // Whether text is shown since the last line break, cell edge or list marker.
  let midLine = false
  // Whether alt text here would touch the text before it.
  let needsGap = false
  // Whether alt text came last, so words right after it need a space.
  let afterImage = false
  // Whether an OWN_LINE break came last, so a line break or block end right after it adds no blank line.
  let ownBreak = false
  // The line break in the source right here that belongs to that break, if any.
  let dropNewline: RegExp | null = null
  let inPre = false
  let last = 0
  for (let match = markup.exec(html); match; match = markup.exec(html)) {
    const source = html.slice(last, match.index)
    const between: string = dropNewline ? source.replace(dropNewline, '') : source
    if (between) {
      // `\v` is a line break typed inside `<pre>`, so blank lines there are not collapsed.
      text += spacedFromImage(inPre ? between.replaceAll('\n', '\v') : between, afterImage)
      const shown = between.includes('&') ? decodeText(between) : between
      needsGap = /[^\s(]/.test(shown.at(-1) ?? '')
      afterImage = false
      ownBreak &&= COLLAPSIBLE.test(between)
      const lineStart = shown.lastIndexOf('\n') + 1
      midLine = (midLine && lineStart === 0) || /\S/.test(shown.slice(lineStart))
    }
    if (source && (!ownBreak || between !== source)) {
      dropNewline = null
    }
    last = markup.lastIndex
    const [, slash, name] = match
    if (!name) {
      continue
    }
    const tagName = name.toLowerCase()
    if (tagName === 'a') {
      runs.push({ text, href })
      text = ''
      href = slash ? '' : (parseHtmlAttributes(match[0].slice('<a'.length, -1)).get('href') ?? '')
    }
    const endTag =
      !slash && !unclosed.has(tagName)
        ? tagName === 'script'
          ? HIDDEN_CLOSERS.script
          : tagName === 'style'
            ? HIDDEN_CLOSERS.style
            : tagName === 'head'
              ? HIDDEN_CLOSERS.head
              : undefined
        : undefined
    if (endTag) {
      endTag.lastIndex = last
      if (endTag.test(html)) {
        last = markup.lastIndex = endTag.lastIndex
      } else {
        unclosed.add(tagName)
      }
      continue
    }
    if (tagName === 'img') {
      const words = imageText(match[0])
      if (words) {
        text += (needsGap ? ' ' : '') + words
        midLine = needsGap = afterImage = true
        ownBreak = false
        dropNewline = null
        continue
      }
    }
    if (tagName === 'pre') {
      inPre = !slash
    }
    const ownLine = midLine && OWN_LINE.test(tagName)
    if (ownLine && CELL_ENDS_NEXT.test(html.slice(last))) {
      midLine = false
      continue
    }
    const breaksLine = ownLine || (midLine && !slash && tagName !== 'li' && BLOCK_END.test(tagName))
    if (ownBreak && slash && BLOCK_END.test(tagName)) {
      ownBreak = false
      dropNewline = null
      continue
    }
    const tagText = breaksLine ? '\n' : tagToText(tagName, Boolean(slash))
    text += tagText
    if (tagText) {
      midLine = needsGap = afterImage = false
      ownBreak = ownLine || (ownBreak && tagText === '\0')
      dropNewline = !ownBreak
        ? null
        : tagName === 'pre' && !slash
          ? PRE_LINE_BREAK
          : SOURCE_LINE_BREAK
    } else if (inPre && !slash && tagName !== 'pre') {
      dropNewline = null
    }
  }
  const source = html.slice(last)
  const rest = dropNewline ? source.replace(dropNewline, '') : source
  runs.push({ text: text + spacedFromImage(rest, afterImage), href })
  return runs
}

function textRunsToText(runs: TextRun[]): string {
  let shown = ''
  for (const { text, href } of runs) {
    const label = decodeText(text)
    const address = href && linkAddress(href)
    shown += address ? linkText(label, address) : label
  }
  return (
    shown
      // One space between cells' visible text; empty spacer cells and cells that end a line add none.
      .replace(/(?<=[^\s\0])\0+(?=[^\s\0])/g, ' ')
      .replaceAll('\0', '')
      // Only from the first space or tab of a run, so a long run that ends in text stays linear.
      .replace(/(?<![ \t])[ \t]+(?=[\n\v])/g, '')
      .replace(/[\n\v]{3,}/g, (breaks) => (breaks.includes('\n') ? '\n\n' : breaks))
      .replaceAll('\v', '\n')
      .trim()
  )
}

// An HTML email or file as plain text: block ends become line breaks, tags go, entities are decoded.
export function htmlToText(html: string): string {
  return textRunsToText(readTextRuns(html))
}

const NAMED_REFERENCE = /&[a-z][a-z0-9]*;/gi

// HTML defines 2,125 names that end in `;`; a message with more distinct ones is made up, and the
// rest stay as written.
const MAX_REFERENCE_NAMES = 2125

// A named reference takes at most 33 characters, so only the start of a longer address can be shown.
const MAX_ENCODED_ADDRESS_LENGTH = MAX_ADDRESS_LENGTH * 33

// The distinct named references in link addresses that `decodeHtmlEntities` leaves as written.
function uncommonReferences(runs: TextRun[]): string[] {
  const references = new Set<string>()
  for (const { href } of runs) {
    const found = href.slice(0, MAX_ENCODED_ADDRESS_LENGTH).match(NAMED_REFERENCE) ?? []
    for (const reference of found) {
      if (references.size === MAX_REFERENCE_NAMES) {
        break
      }
      references.add(reference)
    }
  }
  return [...references].filter((reference) => decodeHtmlEntities(reference) === reference)
}

const toNumericReferences = (text: string): string =>
  Array.from(text, (character) => `&#${character.codePointAt(0)};`).join('')

// `htmlToText` with link addresses fully decoded, as a browser follows them. The HTML parser, which
// knows every named reference, loads only for a message whose links hold a less common one.
export async function htmlMessageToText(html: string): Promise<string> {
  const runs = readTextRuns(html)
  const references = uncommonReferences(runs)
  if (references.length === 0) {
    return textRunsToText(runs)
  }
  const joined = references.join(' ')
  const { fromHtmlIsomorphic } = await import('hast-util-from-html-isomorphic')
  // An attribute, because HTML decodes text differently: `&notit;` stays literal only here.
  const [element] = fromHtmlIsomorphic(`<a title="${joined}">`, { fragment: true }).children
  const decoded = element?.type === 'element' ? String(element.properties.title) : joined
  if (decoded === joined) {
    return textRunsToText(runs)
  }
  // Numeric, so that `linkAddress` still decodes each reference exactly once.
  const numeric = new Map<string, string>()
  for (const [index, text] of decoded.split(' ').entries()) {
    if (text !== references[index]) {
      numeric.set(references[index], toNumericReferences(text))
    }
  }
  for (const run of runs) {
    const start = run.href
      .slice(0, MAX_ENCODED_ADDRESS_LENGTH)
      .replace(NAMED_REFERENCE, (reference) => numeric.get(reference) ?? reference)
    run.href = start + run.href.slice(MAX_ENCODED_ADDRESS_LENGTH)
  }
  return textRunsToText(runs)
}
