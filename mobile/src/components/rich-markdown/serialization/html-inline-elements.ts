import { encodeConflictingStars, isBareUrlAnchor } from './html-emphasis-delimiter'
import { codeFenceFor } from './markdown-code-fence'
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

export function titleMarkdown(node: Element): string {
  const title = node.getAttribute('title')
  return title === null || /[")\n\\]/.test(title) ? '' : ` "${title}"`
}

export const singleLineText = (text: string): string =>
  text.replace(/\r\n?|\n/g, ' ').replace(/<(?=[bB][rR][ \t]*\/?>)/g, '&lt;')

export function markKindForTag(tag: string): 'strong' | 'em' | 'strike' | null {
  return tag === 'strong' || tag === 'b'
    ? 'strong'
    : tag === 'em' || tag === 'i'
      ? 'em'
      : tag === 's' || tag === 'del' || tag === 'strike'
        ? 'strike'
        : null
}

export function imageMarkdown(el: Element): string {
  const path = el.getAttribute(WORKSPACE_IMAGE_PATH_ATTRIBUTE) ?? el.getAttribute('src')
  return `![${el.getAttribute('alt') ?? ''}](${path ?? ''}${titleMarkdown(el)})`
}

export function formatAnchorMarkdown(
  el: Element,
  label: string,
  parts: string[],
  kinds: number[],
  canTouchPrev: boolean,
  hasOddBs: () => boolean
): [string, number] {
  if (isBareUrlAnchor(el, label)) {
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
  return [`[${label}](${el.getAttribute('href') ?? ''}${titleMarkdown(el)})`, resetBsAt]
}

export function encodeStarRunText(
  value: string,
  prev: string,
  prevKind: number,
  markKind: 'strong' | 'em' | 'strike' | null,
  hasWs: boolean
): string {
  const exp: 0 | 1 | 2 = markKind === 'strong' ? 2 : markKind === 'em' ? 1 : 0
  const skipClose: 0 | 1 | 2 =
    !hasWs && prevKind === 3 && exp !== 0 && prev.length === exp && prev[0] === '*' ? exp : 0
  return encodeConflictingStars(
    value,
    skipClose,
    !hasWs && prevKind === 2 && (prev === '_' || prev === '__')
  )
}
