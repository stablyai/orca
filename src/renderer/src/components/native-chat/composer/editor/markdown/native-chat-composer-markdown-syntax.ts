import type { Nodes, Root } from 'mdast'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import {
  atMargin,
  chunkSource,
  codeBlock,
  itemContent,
  markdownChunks,
  type CodeBlock,
  type MarkdownChunk
} from './native-chat-composer-markdown-chunks'
import { remarkSkipImpossibleGfm } from '../../../../../../../shared/markdown/remark-gfm-probes'
import { doubleTildeStrikethrough } from '../../../../../../../shared/markdown/comment-markdown-remark-plugins'

export type { CodeBlock, MarkdownChunk } from './native-chat-composer-markdown-chunks'

export type MarkdownMark = 'strong' | 'emphasis' | 'strike' | 'code' | 'link'

type MarkdownLineStyle =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'quote'
  | 'rule'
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

// Disable setext underlines so typing `-` under text to start a bullet list does not flash it into a heading.
const parser = unified()
  .data('micromarkExtensions', [{ disable: { null: ['setextUnderline'] } }])
  .use(remarkParse)
  .use([doubleTildeStrikethrough])
  .use(remarkSkipImpossibleGfm)
  .use(remarkCjkFriendly)

// The sent message does read setext underlines, so the toolbar's edits must see them.
const previewParser = unified()
  .use(remarkParse)
  .use([doubleTildeStrikethrough])
  .use(remarkSkipImpossibleGfm)
  .use(remarkCjkFriendly)

/** Every node of the text that has a place in it, as the preview reads it, parents first. */
export function markdownNodes(text: string): Nodes[] {
  // A bare CR is a line break to the parser but not to the editor; same length keeps offsets.
  const nodes: Nodes[] = [previewParser.parse(text.replaceAll('\r', ' '))]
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
  return read(previewParser.parse(text.replaceAll('\r', ' '))).replace(/\s+/g, '')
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

/** A block's styling, and the reference definitions the parser found in it. */
type ParsedBlock = Omit<MarkdownSyntax, 'code'> & { definitions: string[] }

/** One parsed block, by its text, so the next read reparses only the blocks that changed. */
export type MarkdownBlocks = ReadonlyMap<string, ParsedBlock>

/** The styling the text calls for. Blocks found in `previous` are reused; the returned blocks are
 *  this text's, to pass back on the next read. `definitions` changes when the text of any
 *  reference definition does, which can restyle blocks that did not change. */
export function readMarkdownSyntax(
  input: string,
  previous: MarkdownBlocks = new Map()
): {
  syntax: MarkdownSyntax
  blocks: MarkdownBlocks
  chunks: MarkdownChunk[]
  definitions: string
} {
  // A bare CR is a line break to the parser but not to the editor; same length keeps offsets.
  const text = input.replaceAll('\r', ' ')
  const syntax: MarkdownSyntax = { marks: [], lines: [], bullets: [], tasks: [], code: [] }
  const blocks = new Map<string, ParsedBlock>()
  // Where the last chunk at the margin starts: the lists that hold the chunks below begin there.
  let margin = 0
  const chunks = [...markdownChunks(text)].map((chunk) => {
    if (atMargin(text, chunk)) {
      margin = chunk.from
      return chunk
    }
    const parse = (source: string): Root => parser.parse(source)
    return chunk.kind === 'markdown'
      ? { ...chunk, context: itemContent(text, margin, chunk, parse) }
      : chunk
  })
  const parsed = (source: string, definitions = ''): ParsedBlock => {
    // Before the block, as HTML left open at its end would swallow definitions after it.
    const key = definitions ? `${definitions}\n\n${source}` : source
    // The length tells a block's own text from one with definitions before it.
    const id = `${source.length}:${key}`
    const block = blocks.get(id) ?? previous.get(id) ?? parseBlock(key, key.length - source.length)
    blocks.set(id, block)
    return block
  }
  const sources = chunks.map((chunk) => {
    const parsable =
      chunk.kind === 'markdown' &&
      chunk.to - chunk.from <= MAX_PARSED_BLOCK &&
      delimiterCount(text.slice(chunk.from, chunk.to)) <= MAX_DELIMITERS
    return parsable ? chunkSource(text, chunk) : null
  })
  // A `[label][ref]` link needs its definition, which usually sits in another block.
  const definitions = sources
    .flatMap((read) => (read === null ? [] : parsed(read.source).definitions))
    .join('\n\n')
  for (const [ordinal, chunk] of chunks.entries()) {
    if (chunk.kind === 'code') {
      syntax.code.push(codeBlock(text, chunk))
      continue
    }
    const read = sources[ordinal]
    if (read === null) {
      continue
    }
    const { source, place, lead, leadLines } = read
    const block = definitions && source.includes('[') ? parsed(source, definitions) : parsed(source)
    const at = <T extends Range>(range: T): T => ({
      ...range,
      from: place(range.from),
      to: place(range.to)
    })
    // The stand-in item above the chunk is not drawn.
    const own = (range: Range): boolean => range.from >= lead
    // Markers are mapped by their ends: a run over dedented lines is longer in the prompt text.
    syntax.marks.push(
      ...block.marks.filter(own).map((mark) => {
        const from = place(mark.from)
        const to = place(mark.to)
        const open = place(mark.from + mark.open) - from
        return { ...mark, from, to, open, close: to - place(mark.to - mark.close) }
      })
    )
    syntax.bullets.push(...block.bullets.filter(own).map(at))
    syntax.tasks.push(...block.tasks.filter(own).map(at))
    syntax.lines.push(
      ...block.lines
        .filter((line) => line.line >= leadLines)
        .map((line) => ({
          ...line,
          line: line.line - leadLines + chunk.line,
          marker: line.marker && at(line.marker)
        }))
    )
  }
  return { syntax, blocks, chunks, definitions }
}

/** The styling of `source` from `skip` on, with offsets and lines counted from there; what comes
 *  before is context, such as definitions. */
function parseBlock(source: string, skip: number): ParsedBlock {
  const block: ParsedBlock = { marks: [], lines: [], bullets: [], tasks: [], definitions: [] }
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
    if (node.type === 'definition') {
      // Rebuilt from what the parser read, so a definition in a quote or list item reads the same
      // after the rest of the text.
      // Decoded, `&` could start a reference and a line break would end the destination, so they
      // are written escaped and as references.
      const escape = (value: string): string =>
        value.replace(/[\\<>"&]/g, '\\$&').replace(/[\n\r]/g, (char) => `&#${char.charCodeAt(0)};`)
      const title = node.title == null ? '' : ` "${escape(node.title)}"`
      // The label as written: decoded, `[a&amp;b]` would match `[a&b]`, which it does not.
      const written = /^\[((?:\\[^\n]|[^\\\]\n])*)\]:/.exec(source.slice(from))?.[1]
      const label = written ?? node.label ?? node.identifier
      block.definitions.push(`[${label}]: <${escape(node.url)}>${title}`)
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
      // An empty `[]` label still hides its brackets and address.
      const empty = source[from] === '[' ? from + 1 : from
      const first = node.children.at(0)?.position?.start.offset ?? empty
      const last = node.children.at(-1)?.position?.end.offset ?? empty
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
      // Styling a bare `#` early would hold an IME's next syllables at heading size.
      const atx = /^[ \t]*#{1,6}[ \t]+/.exec(source.slice(from, to))
      const style = node.depth === 1 ? 'h1' : node.depth === 2 ? 'h2' : 'h3'
      if (atx) {
        block.lines.push({ line: firstLine, style, marker: { from, to: from + atx[0].length } })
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
  // Only what lies in the block's own text is drawn, placed in that text.
  const skipped = source.slice(0, skip).split('\n').length - 1
  const own = (range: Range): boolean => range.from >= skip
  const place = <T extends Range>(range: T): T => ({
    ...range,
    from: range.from - skip,
    to: range.to - skip
  })
  return {
    marks: block.marks.filter(own).map(place),
    lines: block.lines
      .filter((line) => line.line >= skipped)
      .map(({ marker, ...line }) => ({
        ...line,
        line: line.line - skipped,
        ...(marker ? { marker: place(marker) } : {})
      })),
    bullets: block.bullets.filter(own).map(place),
    tasks: block.tasks.filter(own).map(place),
    definitions: block.definitions
  }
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
