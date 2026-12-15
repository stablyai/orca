import { encodeStars, isBareUrl } from './html-emphasis-delimiter'
import { codeFenceFor } from './markdown-code-fence'
import { encodeImageAltText, encodeLiteralEntities } from './markdown-escaping'
import { WORKSPACE_IMAGE_PATH_ATTRIBUTE } from './markdown-inline-render'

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

export function imgMd(el: Element): string {
  const path = el.getAttribute(WORKSPACE_IMAGE_PATH_ATTRIBUTE) ?? el.getAttribute('src') ?? ''
  const alt = encodeImageAltText(el.getAttribute('alt') ?? '')
  return `![${alt}](${encodeLiteralEntities(path)}${titleMarkdown(el)})`
}

export function anchorMd(
  el: Element,
  label: string,
  parts: string[],
  kinds: number[],
  canTouchPrev: boolean,
  hasOddBs: () => boolean
): [string, number] {
  if (isBareUrl(el)) {
    return [label, -1]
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
  return [`[${label}](${href}${titleMarkdown(el)})`, resetBsAt]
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
