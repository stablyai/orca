import { codeFenceFor } from './markdown-code-fence'
import {
  encodeConflictingStars,
  endsWithLineBreak,
  findNonEmpty,
  isBareUrlAnchor,
  PART_BREAK,
  PART_CLOSE_DELIM,
  PART_OPEN_DELIM,
  PART_OTHER,
  PART_PLAIN,
  textHasUnescapedUnderscore
} from './html-emphasis-delimiter'
import { finalizeEmittedMarks } from './html-mark-boundaries'
import {
  emitInlineMark,
  emitRunChunk,
  hasOddTrailingBackslashCached,
  LINE_BREAK_TAG,
  markKindFor,
  pushRunChunk,
  type InlineLineBreaks,
  type InlineRunState
} from './html-inline-marks'
import {
  UNDERSCORE_DELIMITER_ATTRIBUTE,
  WORKSPACE_IMAGE_PATH_ATTRIBUTE
} from './markdown-inline-render'

export { LINE_BREAK_TAG, type InlineLineBreaks }

function renderedText(node: Node): string {
  if (node.nodeType === Node.COMMENT_NODE) {
    return ''
  }
  if (node instanceof Element) {
    if (node.tagName.toLowerCase() === 'br') {
      return '\n'
    }
    return Array.from(node.childNodes).map(renderedText).join('')
  }
  return node.textContent ?? ''
}

// A code span cannot hold a line break (readers turn it into a space), and a raw newline would end a table row or heading.
function inlineCodeText(node: Node): string {
  return textContent(node).replace(/\n/g, ' ')
}

/** A node's text with line breaks kept and browser-created non-breaking spaces turned back into spaces. */
export function textContent(node: Node): string {
  return renderedText(node).replace(/ /g, ' ')
}

function codeMarkdown(code: string): string {
  if (!code) {
    return ''
  }
  const delimiter = codeFenceFor(code, 1)
  const padding =
    code.startsWith('`') ||
    code.endsWith('`') ||
    (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code))
      ? ' '
      : ''
  return `${delimiter}${padding}${code}${padding}${delimiter}`
}

function titleMarkdown(node: Element): string {
  const title = node.getAttribute('title')
  return title === null || /[")\n\\]/.test(title) ? '' : ` "${title}"`
}

function isInlineCode(node: Node): boolean {
  return (
    node instanceof Element &&
    node.tagName.toLowerCase() === 'code' &&
    node.parentElement !== null &&
    node.parentElement.tagName.toLowerCase() !== 'pre'
  )
}

function singleLineText(text: string): string {
  return text.replace(/\r\n?|\n/g, ' ').replace(/<(?=[bB][rR][ \t]*\/?>)/g, '&lt;')
}

/** Where the trailing run of `<br />` tags (spaces between them included) starts, and its length. */
export function trailingLineBreaks(markdown: string): { start: number; count: number } {
  let start = markdown.length
  let count = 0
  for (;;) {
    let end = start
    while (end > 0 && /\s/.test(markdown[end - 1] ?? '')) {
      end -= 1
    }
    if (!markdown.endsWith(LINE_BREAK_TAG, end)) {
      return { start, count }
    }
    start = end - LINE_BREAK_TAG.length
    count += 1
  }
}

function flushText(s: InlineRunState): void {
  if (!s.text) {
    return
  }
  const raw = s.text.replace(/\u00a0/g, ' ')
  s.text = ''
  if (s.b === 'item' && /^[ \t\r\n]*$/.test(raw)) {
    s.ws += singleLineText(raw)
    return
  }
  let value = s.b === 'newline' ? raw : singleLineText(raw)
  if (s.ud > 0 && value.includes('_') && textHasUnescapedUnderscore(value)) {
    s.hu = true
  }
  if (s.sd > 0 && value.includes('*')) {
    const prevPart = s.p.at(-1) ?? ''
    const prevKind = s.k.at(-1) ?? PART_OTHER
    const expectedCloseLen: 0 | 1 | 2 = s.mk === 'strong' ? 2 : s.mk === 'em' ? 1 : 0
    const skipSameCloseLen: 0 | 1 | 2 =
      !s.ws &&
      prevKind === PART_CLOSE_DELIM &&
      expectedCloseLen !== 0 &&
      prevPart.length === expectedCloseLen &&
      prevPart[0] === '*'
        ? expectedCloseLen
        : 0
    const skipUnderLead =
      !s.ws && prevKind === PART_OPEN_DELIM && (prevPart === '_' || prevPart === '__')
    value = encodeConflictingStars(value, skipSameCloseLen, skipUnderLead)
  }
  emitRunChunk(s, value, false, false, PART_PLAIN)
}

function flushCode(s: InlineRunState): void {
  if (!s.code) {
    return
  }
  const md = codeMarkdown(s.code)
  s.code = ''
  emitRunChunk(s, md, false, false, PART_OTHER)
}

function flushPending(s: InlineRunState): void {
  flushText(s)
  flushCode(s)
}

function visitNodes(s: InlineRunState, nodes: Iterable<Node>): void {
  for (const child of nodes) {
    if (isInlineCode(child)) {
      flushText(s)
      s.code += inlineCodeText(child)
      continue
    }
    if (child.nodeType === Node.TEXT_NODE) {
      if (child.textContent) {
        flushCode(s)
        s.text += child.textContent
      }
      continue
    }
    if (!(child instanceof Element)) {
      continue
    }
    const tag = child.tagName.toLowerCase()
    if (tag === 'label') {
      continue
    }
    if (tag === 'br') {
      flushPending(s)
      emitRunChunk(s, s.b === 'newline' ? '\n' : LINE_BREAK_TAG, false, s.b === 'item', PART_BREAK)
      continue
    }
    if (tag === 'img') {
      flushPending(s)
      const path = child.getAttribute(WORKSPACE_IMAGE_PATH_ATTRIBUTE) ?? child.getAttribute('src')
      emitRunChunk(
        s,
        `![${child.getAttribute('alt') ?? ''}](${path ?? ''}${titleMarkdown(child)})`,
        false,
        false,
        PART_OTHER
      )
      continue
    }
    if (tag === 'a') {
      flushPending(s)
      const href = child.getAttribute('href') ?? ''
      const label = inlineChildren(child, s.b)
      const bare = isBareUrlAnchor(child, label)
      if (!bare && !s.ws && !(s.pb && s.em && !s.pk)) {
        const prevIdx = findNonEmpty(s.p, s.p.length, -1)
        if (prevIdx !== -1 && s.k[prevIdx] === PART_PLAIN) {
          const prevPart = s.p[prevIdx]!
          if (hasOddTrailingBackslashCached(s)) {
            s.p[prevIdx] = `${prevPart.slice(0, -1)}&#92;`
            s.bi = Math.min(s.bi, prevIdx)
          } else if (prevPart.endsWith('!')) {
            s.p[prevIdx] = `${prevPart.slice(0, -1)}&#33;`
          }
        }
      }
      emitRunChunk(
        s,
        bare ? label : `[${label}](${href}${titleMarkdown(child)})`,
        false,
        false,
        PART_OTHER
      )
      continue
    }
    if (s.b === 'item' && (tag === 'p' || tag === 'div')) {
      const md = inlineChildren(child, s.b).trim()
      if (!md) {
        continue
      }
      flushPending(s)
      emitRunChunk(s, md, true, endsWithLineBreak(child), PART_OTHER)
      continue
    }
    const kind = markKindFor(child)
    if (kind) {
      emitInlineMark(
        s,
        kind,
        child.getAttribute(UNDERSCORE_DELIMITER_ATTRIBUTE),
        child,
        flushPending,
        visitNodes,
        endsWithLineBreak
      )
      continue
    }
    visitNodes(s, child.childNodes)
  }
}

function runInlineSerialization(nodes: Iterable<Node>, breaks: InlineLineBreaks): string {
  const s: InlineRunState = {
    b: breaks,
    p: [],
    k: [],
    m: null,
    pu: false,
    code: '',
    text: '',
    ws: '',
    em: false,
    pb: false,
    pk: false,
    hu: false,
    ud: 0,
    sd: 0,
    mk: null,
    fi: -1,
    li: -1,
    bi: 0,
    bo: false
  }
  visitNodes(s, nodes)
  flushPending(s)
  if (s.ws && !s.pb) {
    pushRunChunk(s, s.ws, PART_PLAIN)
  }
  if (s.m) {
    finalizeEmittedMarks(s.p, s.k, s.m, s.pu)
  }
  return s.p.join('')
}

export function inlineMarkdown(
  node: Node | null | undefined,
  breaks: InlineLineBreaks = 'newline'
): string {
  return node ? runInlineSerialization([node], breaks) : ''
}

export function inlineChildren(element: Element, breaks: InlineLineBreaks = 'newline'): string {
  return runInlineSerialization(element.childNodes, breaks)
}

export function inlineNodesMarkdown(
  nodes: Iterable<Node>,
  breaks: InlineLineBreaks = 'newline'
): string {
  return runInlineSerialization(nodes, breaks)
}
