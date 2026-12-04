import { codeFenceFor } from './markdown-code-fence'
import {
  encodeConflictingStars,
  endsWithLineBreak,
  isBareUrlAnchor,
  PART_BREAK,
  PART_CLOSE_DELIM,
  PART_OPEN_DELIM,
  PART_OTHER,
  PART_PLAIN,
  prevNonEmptyIdx,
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

function flushText(state: InlineRunState): void {
  if (!state.text) {
    return
  }
  const raw = state.text.replace(/\u00a0/g, ' ')
  state.text = ''
  if (state.breaks === 'item' && /^[ \t\r\n]*$/.test(raw)) {
    state.whitespace += singleLineText(raw)
    return
  }
  let value = state.breaks === 'newline' ? raw : singleLineText(raw)
  if (state.insidePreservedUnder > 0 && value.includes('_') && textHasUnescapedUnderscore(value)) {
    state.hasUnescapedUnder = true
  }
  if (state.insideStarDepth > 0 && value.includes('*')) {
    const prevPart = state.parts.at(-1) ?? ''
    const prevKind = state.partKinds.at(-1) ?? PART_OTHER
    const expectedCloseLen: 0 | 1 | 2 =
      state.currentMarkKind === 'strong' ? 2 : state.currentMarkKind === 'em' ? 1 : 0
    const skipSameCloseLen: 0 | 1 | 2 =
      !state.whitespace &&
      prevKind === PART_CLOSE_DELIM &&
      expectedCloseLen !== 0 &&
      prevPart.length === expectedCloseLen &&
      prevPart[0] === '*'
        ? expectedCloseLen
        : 0
    const skipUnderLead =
      !state.whitespace && prevKind === PART_OPEN_DELIM && (prevPart === '_' || prevPart === '__')
    value = encodeConflictingStars(value, skipSameCloseLen, skipUnderLead)
  }
  emitRunChunk(state, value, false, false, PART_PLAIN)
}

function flushCode(state: InlineRunState): void {
  if (!state.code) {
    return
  }
  const md = codeMarkdown(state.code)
  state.code = ''
  emitRunChunk(state, md, false, false, PART_OTHER)
}

function flushPending(state: InlineRunState): void {
  flushText(state)
  flushCode(state)
}

function visitNodes(state: InlineRunState, nodes: Iterable<Node>): void {
  for (const child of nodes) {
    if (isInlineCode(child)) {
      flushText(state)
      state.code += inlineCodeText(child)
      continue
    }
    if (child.nodeType === Node.TEXT_NODE) {
      if (child.textContent) {
        flushCode(state)
        state.text += child.textContent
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
      flushPending(state)
      emitRunChunk(
        state,
        state.breaks === 'newline' ? '\n' : LINE_BREAK_TAG,
        false,
        state.breaks === 'item',
        PART_BREAK
      )
      continue
    }
    if (tag === 'img') {
      flushPending(state)
      const path = child.getAttribute(WORKSPACE_IMAGE_PATH_ATTRIBUTE) ?? child.getAttribute('src')
      emitRunChunk(
        state,
        `![${child.getAttribute('alt') ?? ''}](${path ?? ''}${titleMarkdown(child)})`,
        false,
        false,
        PART_OTHER
      )
      continue
    }
    if (tag === 'a') {
      flushPending(state)
      const href = child.getAttribute('href') ?? ''
      const label = inlineChildren(child, state.breaks)
      const bare = isBareUrlAnchor(child, label)
      if (
        !bare &&
        !state.whitespace &&
        !(state.previousBlock && state.emitted && !state.previousEndsWithBreak)
      ) {
        const prevIdx = prevNonEmptyIdx(state.parts, state.parts.length)
        if (prevIdx !== -1 && state.partKinds[prevIdx] === PART_PLAIN) {
          const prevPart = state.parts[prevIdx]!
          if (hasOddTrailingBackslashCached(state)) {
            state.parts[prevIdx] = `${prevPart.slice(0, -1)}&#92;`
            state.bsCheckedIdx = Math.min(state.bsCheckedIdx, prevIdx)
          } else if (prevPart.endsWith('!')) {
            state.parts[prevIdx] = `${prevPart.slice(0, -1)}&#33;`
          }
        }
      }
      const md = bare ? label : `[${label}](${href}${titleMarkdown(child)})`
      emitRunChunk(state, md, false, false, PART_OTHER)
      continue
    }
    if (state.breaks === 'item' && (tag === 'p' || tag === 'div')) {
      const md = inlineChildren(child, state.breaks).trim()
      if (!md) {
        continue
      }
      flushPending(state)
      emitRunChunk(state, md, true, endsWithLineBreak(child), PART_OTHER)
      continue
    }
    const kind = markKindFor(child)
    if (kind) {
      emitInlineMark(
        state,
        kind,
        child.getAttribute(UNDERSCORE_DELIMITER_ATTRIBUTE),
        child,
        flushPending,
        visitNodes,
        endsWithLineBreak
      )
      continue
    }
    // Transparent wrapper (`<span>`, `<font>`, etc.): flatten straight into the same stream.
    visitNodes(state, child.childNodes)
  }
}

function runInlineSerialization(nodes: Iterable<Node>, breaks: InlineLineBreaks): string {
  const state: InlineRunState = {
    breaks,
    parts: [],
    partKinds: [],
    marks: null,
    hasPreservedUnder: false,
    code: '',
    text: '',
    whitespace: '',
    emitted: false,
    previousBlock: false,
    previousEndsWithBreak: false,
    hasUnescapedUnder: false,
    insidePreservedUnder: 0,
    insideStarDepth: 0,
    currentMarkKind: null,
    firstContentIdx: -1,
    lastContentIdx: -1,
    bsCheckedIdx: 0,
    bsCheckedOdd: false
  }
  visitNodes(state, nodes)
  flushPending(state)
  if (state.whitespace && !state.previousBlock) {
    pushRunChunk(state, state.whitespace, PART_PLAIN)
  }
  if (state.marks) {
    finalizeEmittedMarks(state.parts, state.partKinds, state.marks, state.hasPreservedUnder)
  }
  return state.parts.join('')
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
