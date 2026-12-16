import {
  createRawMarkdownCodeSpanScanner,
  type MarkdownCodeSpanScanner
} from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { encodeStars, isBareUrl } from './html-emphasis-delimiter'
import { createParenCloseLookup, scanLink } from './markdown-inline-scanners'
import { codeFenceFor } from './markdown-code-fence'
import {
  encodeImageAltText,
  encodeLiteralEntities,
  encodeLiteralEntitiesOutsideCode
} from './markdown-escaping'
import {
  BARE_URL_TAIL_ATTRIBUTE,
  WORKSPACE_IMAGE_PATH_ATTRIBUTE,
  bareUrlHtml,
  renderInline
} from './markdown-inline-render'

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

const TITLE_ESCAPES: Record<string, string> = {
  '"': '&quot;',
  ')': '&#41;',
  '\\': '&#92;'
}

export function titleMarkdown(node: Element): string {
  const title = node.getAttribute('title')
  if (title === null) {
    return ''
  }
  const safe = encodeLiteralEntities(title.replace(/\r\n?|\n/g, ' ')).replace(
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
  return `![${alt}](${encodeLiteralEntities(path)}${titleMarkdown(el)})`
}

/** Whether the reader would take all of this text back as one link's label. */
function readsAsLinkLabel(label: string): boolean {
  const text = `[${label}](x)`
  let codeSpans: MarkdownCodeSpanScanner | undefined
  const getCodeSpans = () => (codeSpans ??= createRawMarkdownCodeSpanScanner(text))
  return (
    scanLink(text, 0, getCodeSpans, createParenCloseLookup(text), null)[0]?.[0] === label.length + 1
  )
}

// A label is written as it is, or with its brackets spelled out when the reader would not take it back whole.
export function anchorMd(
  el: Element,
  label: (spell: boolean) => string,
  parts: string[],
  kinds: number[],
  canTouchPrev: boolean,
  hasOddBs: () => boolean
): [string, number] {
  if (isBareUrl(el)) {
    return [label(false), -1]
  }
  let resetBsAt = -1
  if (canTouchPrev) {
    const prevIdx = parts.length - 1
    const p = prevIdx >= 0 && kinds[prevIdx] === 0 ? parts[prevIdx]! : ''
    if (p) {
      if (hasOddBs()) {
        parts[prevIdx] = `${p.slice(0, -1)}&#92;`
        resetBsAt = prevIdx
      } else if (p.endsWith('!')) {
        parts[prevIdx] = `${p.slice(0, -1)}&#33;`
      }
    }
  }
  const href = encodeLiteralEntities(el.getAttribute('href') ?? '')
  let text = label(false)
  // A link inside a link reads back as neither, however it is written.
  if (/[[\]]/.test(text) && !el.querySelector('a') && !readsAsLinkLabel(text)) {
    text = label(true)
  }
  return [`[${text}](${href}${titleMarkdown(el)})`, resetBsAt]
}

// The `*`, `_` and `~` tails the write in progress put back on their URLs, each as the reader must show it again.
// Null while a write leaves them as text instead.
let rejoinedTails: string[] | null = []
// Numbers each of those URLs for the read-back, so a typed copy of one cannot stand in for it. The page drops a NUL from text.
const TAIL_MARK = /\0\d+\//g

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
  const closable = /[*_~]/.test(tail)
  if (parts.at(-1) !== encodeLiteralEntitiesOutsideCode(url) || (closable && !rejoinedTails)) {
    return text
  }
  let written = encodeLiteralEntitiesOutsideCode(url + tail)
  if (closable && rejoinedTails) {
    const at = url.indexOf('//') + 2
    const mark = `\0${rejoinedTails.length}/`
    rejoinedTails.push(bareUrlHtml(url.slice(0, at) + mark + url.slice(at), tail))
    written = written.slice(0, at) + mark + written.slice(at)
  }
  parts[parts.length - 1] = written
  return text.slice(tail.length)
}

/**
 * Runs a write, and runs it again with emphasis characters after bare URLs left as text when the reader would not
 * take one of them back as that URL's tail: formatting added since the note was read can let it close a mark.
 * When neither way reads back, the tails stay on their URLs.
 */
export function keepingBareUrlTails(write: () => string, breaks: InlineLineBreaks): string {
  rejoinedTails = []
  try {
    const marked = write()
    const tails = rejoinedTails
    if (tails.length === 0) {
      return marked
    }
    const readsBack = (written: string, expected: string[]): boolean => {
      const html = renderInline(written, breaks !== 'newline')
      let from = 0
      for (const tail of expected) {
        from = html.indexOf(tail, from)
        if (from === -1) {
          return false
        }
        from += tail.length
      }
      return true
    }
    const markdown = marked.replace(TAIL_MARK, '')
    if (readsBack(marked, tails)) {
      return markdown
    }
    rejoinedTails = null
    const asText = write()
    const unmarked = tails.map((tail) => tail.replace(TAIL_MARK, ''))
    return readsBack(asText, unmarked) ? asText : markdown
  } finally {
    rejoinedTails = []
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
