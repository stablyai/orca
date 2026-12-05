import type { Nodes, Root } from 'mdast'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import {
  closesFence,
  fencedLines,
  openingFence,
  type FencedBlock
} from '../../../../../../../shared/native-chat/input/composer/native-chat-markdown-lines'

export type MarkdownMark = 'strong' | 'emphasis' | 'strike' | 'code' | 'link'

type MarkdownLineStyle =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'quote'
  | 'rule'
  | 'muted'
  | 'table'
  | 'table-header'
  | 'table-separator'

/** Offsets are in the prompt text, which has one editor paragraph per line. */
export type MarkdownSyntax = {
  /** A styled run; its `open`/`close` markers show only while the selection touches it. */
  marks: { mark: MarkdownMark; from: number; to: number; open: number; close: number }[]
  /** A line style; `marker` shows only while the caret is on the line. */
  lines: { line: number; style: MarkdownLineStyle; marker?: Range }[]
  /** `-`, `*` or `+` drawn as a dot, and `[ ]`/`[x]` drawn as a checkbox, until the caret touches. */
  bullets: Range[]
  tasks: (Range & { checked: boolean })[]
  code: CodeBlock[]
}

type Range = { from: number; to: number }

/** A fenced block by line: the opening fence, its body, and the closing fence when there is one. */
export type CodeBlock = {
  open: number
  close: number | null
  /** The line's info string, which the language picker rewrites. */
  info: Range
  language: string
  body: Range
}

/** A blank-line separated block of the text, or one fenced code block. */
export type MarkdownChunk = { kind: 'markdown' | 'code'; line: number; from: number; to: number }

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkCjkFriendly)

const DEFINITION_LINE = /^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*$/gm

/** Every node of the text that has a place in it, as the preview reads it, parents first. */
export function markdownNodes(text: string): Nodes[] {
  // A bare CR is a line break to the parser but not to the editor; same length keeps offsets.
  const nodes: Nodes[] = [parser.parse(text.replaceAll('\r', ' '))]
  for (let at = 0; at < nodes.length; at++) {
    const node = nodes[at]
    if ('children' in node) {
      nodes.push(...node.children)
    }
  }
  // GFM's bare-address pass can add nodes with no position, which no edit can use.
  return nodes.filter((node) => node.position)
}

/** The characters a reader is shown, spaces aside. */
export function shownText(text: string): string {
  const read = (node: Nodes): string =>
    'children' in node ? node.children.map(read).join('') : 'value' in node ? node.value : ''
  return read(parser.parse(text.replaceAll('\r', ' '))).replace(/\s+/g, '')
}

// Bigger blocks stay plain: parsing one costs about 3 ms per keystroke at this size.
const MAX_PARSED_BLOCK = 5_000
// Emphasis matching grows faster than the text with many delimiters, as does redrawing their runs.
const MAX_DELIMITERS = 200

function delimiterCount(text: string): number {
  let count = 0
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    count += char === '*' || char === '_' || char === '~' || char === '`' ? 1 : 0
  }
  return count
}

/** One parsed block, by its text, so the next read reparses only the blocks that changed. */
export type MarkdownBlocks = ReadonlyMap<string, Omit<MarkdownSyntax, 'code'>>

/** The styling the text calls for. Blocks found in `previous` are reused; the returned blocks are
 *  this text's, to pass back on the next read. */
export function readMarkdownSyntax(
  input: string,
  previous: MarkdownBlocks = new Map()
): { syntax: MarkdownSyntax; blocks: MarkdownBlocks; chunks: MarkdownChunk[] } {
  // A bare CR is a line break to the parser but not to the editor; same length keeps offsets.
  const text = input.replaceAll('\r', ' ')
  const syntax: MarkdownSyntax = { marks: [], lines: [], bullets: [], tasks: [], code: [] }
  const blocks = new Map<string, Omit<MarkdownSyntax, 'code'>>()
  const chunks = [...markdownChunks(text)]
  // A `[label][ref]` link needs its definition, which usually sits in another block.
  const definitions = chunks
    .filter(({ kind }) => kind === 'markdown')
    .flatMap(({ from, to }) => text.slice(from, to).match(DEFINITION_LINE) ?? [])
    .join('\n')
  for (const chunk of chunks) {
    if (chunk.kind === 'code') {
      syntax.code.push(codeBlock(text, chunk))
      continue
    }
    const source = text.slice(chunk.from, chunk.to)
    if (source.length > MAX_PARSED_BLOCK || delimiterCount(source) > MAX_DELIMITERS) {
      continue
    }
    const key = definitions && source.includes('[') ? `${source}\n\n${definitions}` : source
    const block = blocks.get(key) ?? previous.get(key) ?? parseBlock(key)
    blocks.set(key, block)
    const at = <T extends Range>(range: T): T => ({
      ...range,
      from: range.from + chunk.from,
      to: range.to + chunk.from
    })
    syntax.marks.push(...block.marks.map(at))
    syntax.bullets.push(...block.bullets.map(at))
    syntax.tasks.push(...block.tasks.map(at))
    syntax.lines.push(
      ...block.lines.map((line) => ({
        ...line,
        line: line.line + chunk.line,
        marker: line.marker && at(line.marker)
      }))
    )
  }
  return { syntax, blocks, chunks }
}

/** Blank-line separated blocks, with every fenced code block as its own chunk. */
function* markdownChunks(text: string): Generator<MarkdownChunk> {
  let open: MarkdownChunk | null = null
  let code: FencedBlock | null = null
  for (const { line, index, block, closes } of fencedLines(text)) {
    // A list item's code block ends with the item, closed or not.
    if (code && block !== code) {
      yield open!
      open = null
      code = null
    }
    if (block) {
      if (block !== code) {
        if (open) {
          yield open
        }
        open = { kind: 'code', line: index, from: line.start, to: line.end }
        code = block
      }
      open!.to = line.end
      if (closes) {
        yield open!
        open = null
        code = null
      }
    } else if (line.text.trim() === '') {
      if (open) {
        yield open
      }
      open = null
    } else if (open) {
      open.to = line.end
    } else {
      open = { kind: 'markdown', line: index, from: line.start, to: line.end }
    }
  }
  if (open) {
    yield open
  }
}

function codeBlock(text: string, chunk: MarkdownChunk): CodeBlock {
  const lines = text.slice(chunk.from, chunk.to).split('\n')
  const first = lines[0]
  const fence = openingFence(first)!
  const infoStart = first.indexOf(fence.marker) + fence.marker.length
  const info = first.slice(infoStart)
  const closed = lines.length > 1 && closesFence(lines.at(-1)!, fence)
  const bodyFrom = chunk.from + first.length + 1
  return {
    open: chunk.line,
    close: closed ? chunk.line + lines.length - 1 : null,
    info: { from: chunk.from + infoStart, to: chunk.from + first.length },
    language: info.trim().split(/\s/)[0]?.toLowerCase() ?? '',
    body: {
      from: Math.min(bodyFrom, chunk.to),
      to: closed ? Math.max(bodyFrom, chunk.to - lines.at(-1)!.length - 1) : chunk.to
    }
  }
}

function parseBlock(source: string): Omit<MarkdownSyntax, 'code'> {
  const block: Omit<MarkdownSyntax, 'code'> = { marks: [], lines: [], bullets: [], tasks: [] }
  const lineStarts = [0]
  for (let index = source.indexOf('\n'); index !== -1; index = source.indexOf('\n', index + 1)) {
    lineStarts.push(index + 1)
  }
  const lineText = (line: number): string =>
    source.slice(lineStarts[line], (lineStarts[line + 1] ?? source.length + 1) - 1)
  const visit = (node: Nodes): void => {
    const from = node.position?.start.offset
    const to = node.position?.end.offset
    if (from === undefined || to === undefined) {
      return
    }
    const firstLine = node.position!.start.line - 1
    const lastLine = node.position!.end.line - 1
    if (node.type === 'code' || node.type === 'html') {
      return
    }
    if (node.type === 'inlineCode') {
      const run = runLength(source, from)
      block.marks.push({ mark: 'code', from, to, open: run, close: run })
      return
    }
    if (node.type === 'table') {
      for (let line = firstLine; line <= lastLine; line++) {
        const offset = line - firstLine
        const style = offset === 0 ? 'table-header' : offset === 1 ? 'table-separator' : 'table'
        block.lines.push({ line, style })
      }
    } else if (node.type === 'link' || node.type === 'linkReference') {
      // `[label](address)` and `<address>` hide what surrounds the label; a bare address is all label.
      const first = node.children.at(0)?.position?.start.offset ?? from
      const last = node.children.at(-1)?.position?.end.offset ?? to
      block.marks.push({ mark: 'link', from, to, open: first - from, close: to - last })
    }
    if (node.type === 'thematicBreak') {
      block.lines.push({ line: firstLine, style: 'rule', marker: { from, to } })
      return
    }
    if (node.type === 'strong' || node.type === 'emphasis' || node.type === 'delete') {
      const run =
        node.type === 'strong' ? 2 : node.type === 'emphasis' ? 1 : runLength(source, from)
      if (!literalDelimiter(source, from, from + run) && !literalDelimiter(source, to - run, to)) {
        const mark = node.type === 'delete' ? 'strike' : node.type
        block.marks.push({ mark, from, to, open: run, close: run })
      }
    } else if (node.type === 'heading') {
      // At the node, so a heading inside a quote or list item finds its hashes too.
      const atx = /^[ \t]*#{1,6}(?:[ \t]+|$)/.exec(source.slice(from, to))
      const style = node.depth === 1 ? 'h1' : node.depth === 2 ? 'h2' : 'h3'
      if (atx) {
        block.lines.push({ line: firstLine, style, marker: { from, to: from + atx[0].length } })
      } else {
        for (let line = firstLine; line < lastLine; line++) {
          block.lines.push({ line, style })
        }
        block.lines.push({ line: lastLine, style: 'muted' })
      }
    } else if (node.type === 'blockquote') {
      for (let line = firstLine; line <= lastLine; line++) {
        const marker = /^[ \t]{0,3}(?:>[ \t]?)+/.exec(lineText(line))
        const start = lineStarts[line]
        block.lines.push({
          line,
          style: 'quote',
          ...(marker ? { marker: { from: start, to: start + marker[0].length } } : {})
        })
      }
    } else if (node.type === 'listItem') {
      const marker = /^[-*+]|^\d{1,9}[.)]/.exec(source.slice(from))
      if (marker && !/\d/.test(marker[0])) {
        block.bullets.push({ from, to: from + 1 })
      }
      const box = marker && /^[ \t]+(\[([ xX])\])/.exec(source.slice(from + marker[0].length))
      if (box && node.checked != null) {
        const start = from + marker[0].length + box[0].length - box[1].length
        block.tasks.push({ from: start, to: start + 3, checked: box[2] !== ' ' })
      }
    }
    if ('children' in node) {
      for (const child of node.children) {
        visit(child)
      }
    }
  }
  const tree: Root = parser.parse(source)
  visit(tree)
  return block
}

function runLength(text: string, from: number): number {
  let end = from
  while (text[end] === text[from]) {
    end++
  }
  return end - from
}

// A slash, a scheme or a file extension makes a word a path, URL or filename.
const PATH_LIKE = /[\\/]|:\/\/|\.[A-Za-z0-9]{1,24}$/
// Whitespace, brackets and quotes end a word; a path is never longer than this.
const WORD_END = /[\s()[\]{}<>"'`]/
const MAX_WORD = 256

/** A delimiter inside a path or filename is text: `__init__.py`, `src/*.ts`. One at either end of
 *  the word still delimits, so `_src/app.ts_` and `(_src/app.ts_)` are emphasis. */
function literalDelimiter(text: string, from: number, to: number): boolean {
  let start = from
  while (start > 0 && from - start < MAX_WORD && !WORD_END.test(text[start - 1])) {
    start--
  }
  let end = to
  while (end < text.length && end - to < MAX_WORD && !WORD_END.test(text[end])) {
    end++
  }
  const word = text.slice(start, end).replace(/[.,;:!?]+$/, '')
  if (from === start || to >= start + word.length) {
    return false
  }
  return PATH_LIKE.test(word.replace(/^[*_~]+|[*_~]+$/g, ''))
}
