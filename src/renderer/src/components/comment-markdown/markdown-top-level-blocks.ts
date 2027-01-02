// Reparse unsettled blocks; cross-block definitions or HTML require the whole document.

import type { Nodes, Root } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { remarkChatMath } from '#shared/markdown/chat-markdown-math'
import { chatMathCodeFences } from '#shared/markdown/chat-markdown-math-nodes'
import { unified } from 'unified'
import { ownRetainedString } from '#shared/text/own-retained-string'
import { hasLiteralMath, shiftMarkdownPositions } from './markdown-block-tree'
import { appendToTightList } from './markdown-streaming-list'
import { appendToParagraph } from './markdown-streaming-paragraph'
import { appendToTable } from './markdown-streaming-table'

export type MarkdownBlock = {
  /** Source offset, retained for settled blocks on append. */
  start: number
  /** One-based source line. */
  line: number
  text: string
  literalMath?: boolean
  /** Parser-owned end, excluding separators held for the next block. */
  end?: number
  /** Pristine tree in block-local coordinates, before rendering transforms. */
  tree?: Root
  closedFence?: boolean
}

export type MarkdownBlockSplit = {
  source: string
  blocks: readonly MarkdownBlock[]
  /** Cross-block content requires whole-document rendering. */
  whole: boolean
  /** Cached incrementally so streaming tokens do not rescan the full document for BOMs. */
  hasBom?: boolean
  /** Whether parsing from the penultimate block has already confirmed the final cut. */
  tailCutConfirmed?: boolean
}

/** The last block, which is still growing, and the one it may yet join. */
const UNSETTLED_BLOCKS = 2

const blockParser = unified().use(remarkParse).use(remarkGfm)
const mathBlockParser = blockParser().use(remarkChatMath)

/** Tags that cannot hold anything, so cannot hold a later block. */
const VOID_TAG_PATTERN = /^<(?:br|hr|wbr|img)\b[^>]*>$/i

/** HTML that rendering turns into text, such as Vec<T> in prose, never reaches the HTML parser. */
export type HtmlRendersAsText = (html: string) => boolean

/** References and non-void HTML can affect other blocks and require whole-document parsing. */
function reachesAcrossBlocks(node: Nodes, rendersAsText?: HtmlRendersAsText): boolean {
  if (node.type === 'definition' || node.type === 'footnoteDefinition') {
    return true
  }
  if (node.type === 'html') {
    return !VOID_TAG_PATTERN.test(node.value.trim()) && !rendersAsText?.(node.value)
  }
  return (
    'children' in node && node.children.some((child) => reachesAcrossBlocks(child, rendersAsText))
  )
}

function wholeDocument(source: string, literalMath = false, hasBom?: boolean): MarkdownBlockSplit {
  return {
    source,
    blocks: [{ start: 0, line: 1, text: source, literalMath }],
    whole: true,
    hasBom
  }
}

function canParseLastBlock(previous: MarkdownBlockSplit, source: string): boolean {
  const before = previous.blocks.at(-UNSETTLED_BLOCKS)
  const last = previous.blocks.at(-1)
  if (!before || !last) {
    return false
  }
  if (before.closedFence) {
    return true
  }
  if (!previous.tailCutConfirmed || !last.tree) {
    return false
  }
  // After a blank line, unindented prose or a fence cannot join what came before.
  const tail = source.slice(last.start)
  return (
    /\n\r?\n$/.test(before.text) &&
    (/^(?:\p{L}|```|~~~)/u.test(tail) || isFinishedProse(before)) &&
    // HTML and definitions make the reply one block, whose math depends on both parts.
    (!before.literalMath || !/<|\[/.test(tail))
  )
}

/** A paragraph or heading ends at a blank line whatever comes next; math openers may not. */
function isFinishedProse({ tree, text, literalMath }: MarkdownBlock): boolean {
  const type = tree?.children[0]?.type
  return (type === 'paragraph' || type === 'heading') && !literalMath && !/\$\$|\\[[(]/.test(text)
}

// Once an unindented opening fence has its newline, only a closing fence can end the code.
function appendToOpenFence(
  previous: MarkdownBlockSplit,
  source: string,
  math: boolean
): MarkdownBlockSplit | undefined {
  const last = previous.blocks.at(-1)
  const code = last?.tree?.children[0]
  if (
    !last ||
    (previous.blocks.length > 1 && !previous.tailCutConfirmed) ||
    last.closedFence !== false ||
    code?.type !== 'code' ||
    code.lang === 'math' ||
    code.data ||
    code.position?.start.offset !== 0 ||
    code.position.end.offset !== last.text.length ||
    math !== (last.end !== undefined) ||
    !/^(?:```|~~~)/.test(last.text)
  ) {
    return
  }

  const newline = last.text.indexOf('\n')
  const raw = source.slice(last.start)
  // A closer needs three matching markers and can straddle the append boundary.
  const closer = raw[0] === '`' ? '```' : '~~~'
  if (newline === -1 || raw.includes(closer, last.text.length - 2) || /[\r\0]/.test(raw)) {
    return
  }

  const text = last.start > 0 ? ownRetainedString(raw) : raw
  const end = { ...code.position.end, offset: text.length }
  // remend can shorten an open code line by one trailing space.
  if (text.length < last.text.length) {
    end.column--
  }
  for (let i = last.text.length; i < text.length; i++) {
    if (text[i] === '\n') {
      end.line++
      end.column = 1
    } else {
      end.column++
    }
  }
  const value = text.slice(newline + 1, text.endsWith('\n') ? -1 : undefined)
  const updated = {
    ...code,
    lang: code.lang && ownRetainedString(code.lang),
    meta: code.meta && ownRetainedString(code.meta),
    value,
    position: { start: code.position.start, end }
  }
  const block: MarkdownBlock = {
    ...last,
    text,
    ...(math ? { end: source.length } : {}),
    tree: { type: 'root', children: [updated] }
  }
  const blocks = previous.blocks.slice()
  blocks[blocks.length - 1] = block
  return { ...previous, source, blocks }
}

// remend can expose a link label. Keep the row marker and skip labels that might open a block.
function repairsLastLink(source: string, text: string): boolean {
  const open = source.lastIndexOf('[')
  return (
    open > 0 &&
    !/[\r\n]/.test(source.slice(open - 1)) &&
    text.startsWith(source.slice(0, open)) &&
    /^\p{L}/u.test(text.slice(open))
  )
}

// remend can close inline formatting or trim the end while a block streams.
export function repairStreamingBlock(
  block: MarkdownBlock,
  source: string,
  text: string,
  parse: (source: string) => Root
): Root | undefined {
  const tree = block.tree
  const type = tree?.children[0]?.type
  if (
    !tree ||
    tree.children.length !== 1 ||
    (type !== 'list' && type !== 'table' && type !== 'paragraph' && type !== 'code') ||
    (type === 'code' && block.text !== `${text} `) ||
    block.literalMath ||
    // A list interrupting a paragraph can have a different first item when parsed alone.
    (block.start !== 0 && !source.endsWith('\n\n', block.start)) ||
    (type !== 'paragraph' &&
      !text.startsWith(block.text.trimEnd()) &&
      !repairsLastLink(block.text, text))
  ) {
    return
  }
  const previous = { source: block.text, blocks: [{ ...block, start: 0, line: 1 }], whole: false }
  const append =
    type === 'table' ? appendToTable : type === 'paragraph' ? appendToParagraph : appendToTightList
  const repaired = (
    type === 'code'
      ? appendToOpenFence(previous, text, block.end !== undefined)
      : append(previous, text, block.end !== undefined, parse, 0)
  )?.blocks[0].tree
  const position = repaired?.children[0]?.position
  if (!repaired || position?.end.offset !== text.length) {
    return
  }
  return { ...repaired, position: { start: { ...position.start }, end: { ...position.end } } }
}

export function splitMarkdownTopLevelBlocks(
  source: string,
  previous: MarkdownBlockSplit | null,
  math = false,
  parseTree?: (source: string) => Root,
  canReuse: (tail: string) => boolean = () => true,
  rendersAsText?: HtmlRendersAsText
): MarkdownBlockSplit {
  let parse = parseTree
  const grewFromPrevious = previous !== null && source.startsWith(previous.source)
  if (grewFromPrevious && previous.whole && !math) {
    return wholeDocument(source)
  }
  const hasBom = parse
    ? grewFromPrevious && previous.hasBom !== undefined
      ? previous.hasBom || source.includes('\uFEFF', previous.source.length)
      : source.includes('\uFEFF')
    : undefined
  let unsettled =
    parse && grewFromPrevious && canParseLastBlock(previous, source) ? 1 : UNSETTLED_BLOCKS
  // Declining must restore the original discovery window before choosing any cuts.
  const candidateBase = grewFromPrevious ? (previous.blocks.at(-unsettled)?.start ?? 0) : 0
  if (parse && (hasBom || !canReuse(source.slice(candidateBase)))) {
    parse = undefined
    unsettled = UNSETTLED_BLOCKS
  }
  if (parse && grewFromPrevious) {
    const extended =
      appendToParagraph(previous, source, math, parse, candidateBase) ??
      appendToOpenFence(previous, source, math) ??
      appendToTable(previous, source, math, parse, candidateBase) ??
      appendToTightList(previous, source, math, parse, candidateBase)
    if (extended) {
      return extended
    }
  }
  const settled = grewFromPrevious ? previous.blocks.slice(0, -unsettled) : []
  const reparsed = grewFromPrevious ? previous.blocks.at(-unsettled) : undefined
  const base = reparsed?.start ?? 0
  const baseLine = reparsed?.line ?? 1
  // Kept blocks and their trees slice this tail, so a copy pins only it, not this whole version.
  const tail = base > 0 ? ownRetainedString(source.slice(base)) : source
  // Extension syntax still determines block boundaries when the parsed tree can't be reused.
  const tree = parseTree ? parseTree(tail) : (math ? mathBlockParser : blockParser).parse(tail)
  // Micromark strips the leading BOM before assigning offsets, but cuts index the original text.
  if (tail.startsWith('\uFEFF')) {
    shiftMarkdownPositions(tree, -1, 0)
  }
  if (math) {
    chatMathCodeFences(tree, tail)
  }
  if (reachesAcrossBlocks(tree, rendersAsText)) {
    const whole = wholeDocument(source, math && hasLiteralMath(tree), hasBom)
    return parse && base === 0 ? { ...whole, blocks: [{ ...whole.blocks[0], tree }] } : whole
  }
  // Each block runs to the next one's start, so the blank lines between stay in the source.
  const points = tree.children.map((child) =>
    'position' in child ? child.position?.start : undefined
  )
  // Cut at the line start: parsed without its indentation, an opener can nest list items or keep
  // spaces in code, unlike in the whole reply.
  const starts = points.map((point) => (point?.offset ?? 0) - ((point?.column ?? 1) - 1))
  starts[0] = 0
  // Parsing this block alone would strip an interior BOM and expose literal directive text.
  if (hasBom && starts.some((start) => start > 0 && tail[start] === '\uFEFF')) {
    return wholeDocument(source, math && hasLiteralMath(tree), hasBom)
  }
  const blocks = starts.map((start, index): MarkdownBlock => {
    const child = tree.children[index]
    const text = tail.slice(start, starts[index + 1])
    const line = index === 0 ? 1 : (points[index]?.line ?? 1)
    const block: MarkdownBlock = {
      start: base + start,
      line: baseLine + line - 1,
      text,
      ...(math
        ? {
            literalMath: hasLiteralMath(child),
            end: base + (child?.position?.end.offset ?? tail.length)
          }
        : {})
    }
    const prior = grewFromPrevious ? previous.blocks[settled.length + index] : undefined
    if (
      prior?.tree &&
      prior.start === block.start &&
      prior.text === text &&
      prior.literalMath === block.literalMath &&
      prior.end === block.end
    ) {
      return prior
    }
    if (parse && child) {
      block.closedFence = isClosedFence(child, text, start)
      block.tree = { type: 'root', children: [child] }
      shiftMarkdownPositions(block.tree, start, line - 1)
    }
    return block
  })
  // A sliced opener can parse differently until we start there. A one-block reparse keeps that cut.
  const tailCutConfirmed = blocks.length === 2 || (unsettled === 1 && blocks.length === 1)
  return { source, blocks: [...settled, ...blocks], whole: false, hasBom, tailCutConfirmed }
}

function isClosedFence(node: Nodes, source: string, offset: number): boolean {
  if (node.type !== 'code') {
    return false
  }
  const opening = /^ {0,3}(`{3,}|~{3,})[^\r\n]*\r?\n/.exec(source)?.[1]
  if (!opening || !node.position) {
    return false
  }
  const end = (node.position.end.offset ?? offset + source.length) - offset
  const authored = source.slice(0, end)
  const lastLine = authored.slice(authored.lastIndexOf('\n') + 1).replace(/\r$/, '')
  return new RegExp(`^ {0,3}${opening[0]}{${opening.length},}[ \t]*$`).test(lastLine)
}
