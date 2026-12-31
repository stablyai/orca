import { readsAsLinkLabel } from './markdown-inline-url-ends'
import { encodeStars, isBareUrl, nonEmpty, oddBsAt } from './html-emphasis-delimiter'
import { bareUrlLinkEnd, createParenCloseLookup } from './markdown-inline-scanners'
import {
  backtickRuns,
  recordBacktickRuns,
  type BacktickRuns
} from './markdown-code-span-boundaries'
import { codeFenceFor } from './markdown-code-fence'
import {
  decodeMarkdownEntities,
  encodeImageAltText,
  encodeLiteralEntities,
  encodeLiteralEntitiesOutsideCode,
  isSafeUrlSlice
} from './markdown-escaping'
import {
  BARE_URL_LINK_ATTRIBUTE,
  BARE_URL_TAIL_ATTRIBUTE,
  OPEN_PATH_ATTRIBUTE,
  RAW_LINK_TARGET_ATTRIBUTE,
  RAW_LINK_TITLE_ATTRIBUTE,
  WORKSPACE_IMAGE_PATH_ATTRIBUTE,
  bareUrlHtml,
  renderInline
} from './markdown-inline-render'

export { holdSpelledAngle } from './markdown-spelled-angles'

export type InlineLineBreaks = 'newline' | 'cell' | 'item'
export const LINE_BREAK_TAG = '<br />'

function renderedText(node: Node): string {
  if (node.nodeType === Node.COMMENT_NODE) {
    return ''
  }
  if (node instanceof Element) {
    return node.tagName.toLowerCase() === 'br'
      ? '\n'
      : Array.from(node.childNodes).map(renderedText).join('')
  }
  return node.textContent ?? ''
}

/** A node's text with line breaks kept and browser-created non-breaking spaces turned back into spaces. */
export function textContent(node: Node): string {
  return renderedText(node).replace(/\u00a0/g, ' ')
}

export function codeMarkdown(code: string): string {
  if (!code) {
    return ''
  }
  const delimiter = codeFenceFor(code, 1)
  const pad =
    code.startsWith('`') ||
    code.endsWith('`') ||
    (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code))
      ? ' '
      : ''
  return `${delimiter}${pad}${code}${pad}${delimiter}`
}

const TITLE_ESCAPES: Record<string, string> = { '"': '&quot;', ')': '&#41;', '\\': '&#92;' }

function originalLinkValue(
  node: Element,
  value: string,
  attribute = RAW_LINK_TARGET_ATTRIBUTE
): string | undefined {
  const raw = node.getAttribute(attribute)
  return raw && decodeMarkdownEntities(raw) === value ? raw : undefined
}

function linkValue(node: Element, value: string, attribute = RAW_LINK_TARGET_ATTRIBUTE): string {
  const raw = originalLinkValue(node, value, attribute)
  // A bare URL's source includes punctuation outside its href. An edited link owns its new target.
  return raw && !node.hasAttribute(BARE_URL_LINK_ATTRIBUTE) ? raw : encodeLiteralEntities(value)
}

export function titleMarkdown(node: Element): string {
  const title = node.getAttribute('title')
  if (title === null) {
    return ''
  }
  const safe = linkValue(node, title.replace(/\r\n?|\n/g, ' '), RAW_LINK_TITLE_ATTRIBUTE).replace(
    /[")\\]/g,
    (char) => TITLE_ESCAPES[char]!
  )
  return ` "${safe}"`
}

export const oneLine = (text: string): string =>
  text.replace(/\r\n?|\n/g, ' ').replace(/<(?=[bB][rR][ \t]*\/?>)/g, '&lt;')

export function markTag(tag: string): 'strong' | 'em' | 'strike' | null {
  return tag === 'strong' || tag === 'b'
    ? 'strong'
    : tag === 'em' || tag === 'i'
      ? 'em'
      : tag === 's' || tag === 'del' || tag === 'strike'
        ? 'strike'
        : null
}

export function imgMd(el: Element, spell: boolean): string {
  const path = el.getAttribute(WORKSPACE_IMAGE_PATH_ATTRIBUTE) ?? el.getAttribute('src') ?? ''
  const alt = encodeImageAltText(el.getAttribute('alt') ?? '', spell)
  return `![${alt}](${linkValue(el, path)}${titleMarkdown(el)})`
}

const PART_PLAIN = 0
const PART_OTHER = 1

const numeric = (c: string) => `&#${c.charCodeAt(0)};`

function linkAddress(target: string, original = false): string {
  if (!/[()]/.test(target)) {
    return target
  }
  let depth = 0
  for (const char of target) {
    if (char === '(') {
      depth++
    } else if (char === ')' && --depth < 0) {
      break
    }
  }
  return (depth === 0 || original) && readsAsLinkLabel('x', target)
    ? target
    : target.replace(/[\\()]/g, numeric)
}

// A bare URL as `[url](url)`. As on read, punctuation outside the address stays as literal text.
export function explicitLink(url: string): string {
  return explicitLinkOf(decodeMarkdownEntities(url))
}

function explicitLinkOf(text: string): string {
  const end = bareUrlLinkEnd(text)
  // After a link that ends at prose, the tail can hold the next URL.
  const nextUrl = text.slice(end).search(/https?:\/\//)
  const tailEnd = nextUrl === -1 ? text.length : end + nextUrl
  const link = encodeLiteralEntities(text.slice(0, end))
  const label = link.replace(/[[\]`]/g, numeric)
  const tail = encodeLiteralEntities(text.slice(end, tailEnd)).replace(/[*_~![`]|\\$/g, numeric)
  const href = linkAddress(link)
  // Keep the final backslash from escaping the closing delimiter in Markdown previews.
  const written = oddBsAt(label, label.length)
    ? `[${label.slice(0, -1)}&#92;](${href} "")${tail}`
    : `[${label}](${href})${tail}`
  return nextUrl === -1 ? written : written + explicitLinkOf(text.slice(tailEnd))
}

// A URL touching Markdown syntax would consume it. Only the trailing address needs an explicit link.
export function protectUrl(
  parts: string[],
  kinds: number[],
  index: number,
  textUrls: Map<number, number>,
  laterClose: boolean
): void {
  // Extra punctuation typed after an auto-link can be a separate text node.
  while (kinds[index] === PART_PLAIN && !/[\s<>]|&\0|:\/\/|\]\(/.test(parts[index]!)) {
    index--
  }
  const value = parts[index] ?? ''
  const start =
    kinds[index] === PART_OTHER && /^https?:\/\/[^\s<>]+$/.test(value) ? 0 : textUrls.get(index)
  if (start === undefined) {
    // Without a balanced target the reader could take a neighboring image's ')' as the link end.
    const address = value.lastIndexOf('](') + 2
    if (!laterClose || kinds[index] !== PART_PLAIN || address < 2 || value.includes('`')) {
      return
    }
    const at = value.lastIndexOf('[', address - 3)
    if (at === -1 || oddBsAt(value, at) || !readsAsLinkLabel(value.slice(at + 1, address - 2))) {
      return
    }
    if (!isSafeUrlSlice(value, address, value.length)) {
      return
    }
    const end = createParenCloseLookup(value)(address - 1)
    if (end === null) {
      parts[index] = `${value.slice(0, address - 1)}&#40;${value.slice(address)}`
    } else {
      const target = value.slice(address, end)
      if (target.includes('(') && !/[)\s]/.test(target)) {
        parts[index] = `${value.slice(0, end)} ""${value.slice(end)}`
      }
    }
    return
  }
  const url = value.slice(start)
  const beforeUrl = start ? index : nonEmpty(parts, index, -1)
  const before = start ? value.slice(0, start) : (parts[beforeUrl] ?? '')
  const literal = before.endsWith('!') || before.endsWith('](') || oddBsAt(before, before.length)
  if (!literal || kinds[beforeUrl] === PART_PLAIN) {
    const prefix = literal
      ? `${before.slice(0, -1)}&#${before.charCodeAt(before.length - 1)};`
      : before
    if (!start && literal) {
      parts[beforeUrl] = prefix
    }
    parts[index] = (start ? prefix : '') + explicitLink(url)
  }
}

const EMPH_DELIM_ATTR = / data-emphasis-delimiter="__?"/g

function stripDelimAttr(html: string): string {
  return html.includes('data-emphasis-delimiter=') ? html.replace(EMPH_DELIM_ATTR, '') : html
}

// A label is written as it is, or with brackets / literal emphasis spelled out only when the reader would change it.
// `label` flags: bit 1 = emphasis, bit 2 = brackets/backticks, bit 4 = encode all unmatched plain backticks.
export function anchorMd(
  el: Element,
  label: (flags: number, extraRuns: BacktickRuns | null) => string,
  allowLineBreaks: boolean,
  followingRuns: () => BacktickRuns | null,
  parts: string[],
  kinds: number[],
  canTouchPrev: boolean,
  hasOddBs: () => boolean
): [string, number, number?] {
  if (isBareUrl(el)) {
    const text = label(0, null)
    const raw = el.getAttribute(RAW_LINK_TARGET_ATTRIBUTE)
    if (raw && !el.hasAttribute(BARE_URL_TAIL_ATTRIBUTE)) {
      const url = el.textContent ?? ''
      if (decodeMarkdownEntities(raw) === url && text === encodeLiteralEntitiesOutsideCode(url)) {
        return [raw, -1]
      }
    }
    return [text, -1]
  }
  let resetBsAt = -1
  const prevIdx = parts.length - 1
  const p = canTouchPrev && kinds[prevIdx] === PART_PLAIN && parts[prevIdx]
  if (p && hasOddBs()) {
    parts[prevIdx] = `${p.slice(0, -1)}&#92;`
    resetBsAt = prevIdx
  } else if (p && p.endsWith('!')) {
    parts[prevIdx] = `${p.slice(0, -1)}&#33;`
  }
  const href = el.getAttribute('href') ?? ''
  const original = href.includes('(') && el.getAttribute(OPEN_PATH_ATTRIBUTE) === href
  const target = `${linkAddress(linkValue(el, href), original)}${titleMarkdown(el)}`
  let mode = 0
  let runs: BacktickRuns | null = null
  let text = label(0, null)
  // Isolate matching-length backticks before bracket and emphasis checks so newly exposed marks are caught too.
  if (text.includes('`')) {
    runs = followingRuns()
    if (target.includes('`')) {
      const merged = backtickRuns(runs)
      recordBacktickRuns(target, merged)
      runs = merged
    }
    if (runs) {
      text = label(0, runs)
    }
  }
  // A link inside a link reads back as neither, however it is written.
  if (/[[\]]/.test(text) && !el.querySelector('a') && !readsAsLinkLabel(text)) {
    mode = 2
    text = label(2, runs)
  }
  if (/[*_]|~~/.test(text)) {
    const rendered = renderInline(text, allowLineBreaks, true)
    if (/<(?:em|strong|s)[ >]/.test(rendered)) {
      const escaped = label(mode | 5, runs)
      if (
        escaped !== text &&
        stripDelimAttr(rendered) !== stripDelimAttr(renderInline(escaped, allowLineBreaks, true))
      ) {
        text =
          mode === 0 &&
          /[[\]]/.test(escaped) &&
          !el.querySelector('a') &&
          !readsAsLinkLabel(escaped)
            ? label(7, runs)
            : escaped
      }
    }
  }
  if (oddBsAt(text, text.length)) {
    text = `${text.slice(0, -1)}&#92;`
  }
  return [`[${text}](${target})`, resetBsAt, original ? target.length : 0]
}

// Each bare URL with a `*`, `_` or `~` tail in the write in progress, as the reader must show it again.
let closableTails: string[] = []
// Whether this write leaves those tails as text, where the usual escaping applies.
let tailsAsText = false
// Numbers each of those URLs for the read-back, so a typed copy of one cannot stand in for it. The page drops a NUL from text.
const TAIL_MARK = /(:\/\/)\0\d+\//g

/**
 * A text node's text, less the punctuation the reader left after the bare URL before it. That punctuation goes back
 * on the URL just written, as the source had it and ahead of any escaping, unless either was edited since.
 */
export function textAfterBareUrl(node: Node, parts: string[]): string {
  const text = node.textContent ?? ''
  const link = node.previousSibling
  const tail = link instanceof Element && link.getAttribute(BARE_URL_TAIL_ATTRIBUTE)
  if (!tail || !text.startsWith(tail) || !isBareUrl(link)) {
    return text
  }
  const url = link.textContent ?? ''
  if (parts.at(-1) !== encodeLiteralEntitiesOutsideCode(url)) {
    return text
  }
  const raw = originalLinkValue(link, url + tail)
  if (!/[*_~]/.test(tail)) {
    parts[parts.length - 1] = raw ?? encodeLiteralEntitiesOutsideCode(url + tail)
    return text.slice(tail.length)
  }
  const at = url.indexOf('//') + 2
  const mark = `\0${closableTails.length}/`
  closableTails.push(bareUrlHtml(url.slice(0, at) + mark + url.slice(at), tail))
  const written = tailsAsText
    ? encodeLiteralEntitiesOutsideCode(url)
    : (raw ?? encodeLiteralEntitiesOutsideCode(url + tail))
  parts[parts.length - 1] = written.slice(0, at) + mark + written.slice(at)
  return tailsAsText ? text : text.slice(tail.length)
}

/**
 * Runs a write, and runs it again with emphasis characters after bare URLs left as text when the reader would not
 * take one of them back as that URL's tail: formatting added since the note was read can let it close a mark.
 * When neither way reads back, the tails stay on their URLs.
 */
export function keepingBareUrlTails(write: () => string, breaks: InlineLineBreaks): string {
  const readsBack = (written: string): boolean => {
    const html = renderInline(written, breaks !== 'newline').replace(
      / data-raw-link-target="[^"]*"/g,
      ''
    )
    let from = 0
    for (const tail of closableTails) {
      from = html.indexOf(tail, from)
      if (from === -1) {
        return false
      }
      from += tail.length
    }
    return true
  }
  closableTails = []
  try {
    const onUrls = write()
    if (closableTails.length === 0) {
      return onUrls
    }
    if (readsBack(onUrls)) {
      return onUrls.replace(TAIL_MARK, '$1')
    }
    closableTails = []
    tailsAsText = true
    const asText = write()
    return (readsBack(asText) ? asText : onUrls).replace(TAIL_MARK, '$1')
  } finally {
    closableTails = []
    tailsAsText = false
  }
}

export function encodeStarRun(
  value: string,
  prev: string,
  prevKind: number,
  markKind: 'strong' | 'em' | 'strike' | null,
  hasWs: boolean
): string {
  const exp: 0 | 1 | 2 = markKind === 'strong' ? 2 : markKind === 'em' ? 1 : 0
  const skipClose: 0 | 1 | 2 =
    !hasWs && prevKind === 3 && exp !== 0 && prev.length === exp && prev[0] === '*' ? exp : 0
  return encodeStars(value, skipClose, !hasWs && prevKind === 2 && (prev === '_' || prev === '__'))
}
