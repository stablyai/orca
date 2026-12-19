import type { Nodes, Root } from 'mdast'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import {
  fencedLines,
  openingFence,
  type FencedBlock
} from '../../../../../../../shared/native-chat/input/composer/native-chat-markdown-lines'
import { remarkSkipImpossibleGfm } from '../../../../../../../shared/markdown/remark-gfm-probes'
import { doubleTildeStrikethrough } from '../../../../../../../shared/markdown/comment-markdown-remark-plugins'

export type MarkdownMark = 'strong' | 'emphasis' | 'strike' | 'code'

export type MarkdownLink = { from: number; to: number; labelTo: number }

/** Offsets are in the prompt text, which has one editor paragraph per line. */
export type MarkdownSyntax = {
  /** A styled run; its `open`/`close` markers show only while the selection touches it. */
  marks: { mark: MarkdownMark; from: number; to: number; open: number; close: number }[]
  /** Inline `[label](url)` links; `[from, labelTo)` is `[label]` and `[labelTo, to)` is `(url)`. */
  links: MarkdownLink[]
  /** A line style; `marker` shows only while the caret is on the line. */
  lines: { line: number; style: 'h1' | 'h2' | 'h3' | 'quote' | 'rule'; marker?: Range }[]
  /** `-`, `*` or `+` drawn as a dot, and `[ ]`/`[x]` drawn as a checkbox, until the caret touches. */
  bullets: Range[]
  tasks: (Range & { checked: boolean })[]
  code: CodeBlock[]
}

type Range = { from: number; to: number }

/** A closed fenced block by line: the opening fence, its body, and its closing fence. */
export type CodeBlock = {
  open: number
  close: number
  /** The line's info string, which the language picker rewrites. */
  info: Range
  language: string
  body: Range
}

/** A blank-line separated block of the text, or one fenced code block. */
export type MarkdownChunk = { kind: 'markdown' | 'code'; line: number; from: number; to: number }

// Disable setext underlines so typing `-` under text to start a bullet list does not flash it into a heading.
const parser = unified()
  .data('micromarkExtensions', [{ disable: { null: ['setextUnderline'] } }])
  .use(remarkParse)
  .use([doubleTildeStrikethrough])
  .use(remarkSkipImpossibleGfm)
  .use(remarkCjkFriendly)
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
  const syntax: MarkdownSyntax = {
    marks: [],
    links: [],
    lines: [],
    bullets: [],
    tasks: [],
    code: []
  }
  const blocks = new Map<string, Omit<MarkdownSyntax, 'code'>>()
  const chunks = [...markdownChunks(text)]
  for (const chunk of chunks) {
    if (chunk.kind === 'code') {
      syntax.code.push(codeBlock(text, chunk))
      continue
    }
    const source = text.slice(chunk.from, chunk.to)
    if (source.length > MAX_PARSED_BLOCK || delimiterCount(source) > MAX_DELIMITERS) {
      continue
    }
    const block = blocks.get(source) ?? previous.get(source) ?? parseBlock(source)
    blocks.set(source, block)
    const at = <T extends Range>(range: T): T => ({
      ...range,
      from: range.from + chunk.from,
      to: range.to + chunk.from
    })
    syntax.marks.push(...block.marks.map(at))
    syntax.links.push(
      ...block.links.map((link) => ({
        from: link.from + chunk.from,
        to: link.to + chunk.from,
        labelTo: link.labelTo + chunk.from
      }))
    )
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

/** Blank-line separated blocks, with every closed fenced code block as its own chunk. Unclosed
 *  fences and their bodies stay plain: not framed as code and not parsed as Markdown. */
function* markdownChunks(text: string): Generator<MarkdownChunk> {
  let open: MarkdownChunk | null = null
  let code: FencedBlock | null = null
  let codeStart: { line: number; from: number } | null = null
  for (const { line, index, block, closes } of fencedLines(text)) {
    // A list item's unclosed fence ends with the item, leaving its lines plain.
    if (code && block !== code) {
      code = null
      codeStart = null
    }
    if (block) {
      if (block !== code) {
        if (open) {
          yield open
          open = null
        }
        code = block
        codeStart = { line: index, from: line.start }
      }
      if (closes) {
        yield { kind: 'code', line: codeStart!.line, from: codeStart!.from, to: line.end }
        code = null
        codeStart = null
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
  if (!code && open) {
    yield open
  }
}

function codeBlock(text: string, chunk: MarkdownChunk): CodeBlock {
  const lines = text.slice(chunk.from, chunk.to).split('\n')
  const first = lines[0]
  const fence = openingFence(first)!
  const infoStart = first.indexOf(fence.marker) + fence.marker.length
  const info = first.slice(infoStart)
  const bodyFrom = chunk.from + first.length + 1
  return {
    open: chunk.line,
    close: chunk.line + lines.length - 1,
    info: { from: chunk.from + infoStart, to: chunk.from + first.length },
    language: info.trim().split(/\s/)[0]?.toLowerCase() ?? '',
    body: {
      from: Math.min(bodyFrom, chunk.to),
      to: Math.max(bodyFrom, chunk.to - lines.at(-1)!.length - 1)
    }
  }
}

function parseBlock(source: string): Omit<MarkdownSyntax, 'code'> {
  const block: Omit<MarkdownSyntax, 'code'> = {
    marks: [],
    links: [],
    lines: [],
    bullets: [],
    tasks: []
  }
  // Every style collected below needs a literal marker, including the brackets on numbered tasks.
  if (!/[-+*_~`#>[\]]/.test(source)) {
    return block
  }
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
    } else if (node.type === 'link') {
      const split = node.children.length > 0 ? node.children.at(-1)?.position?.end.offset : from + 1
      if (
        node.url &&
        split !== undefined &&
        split > from &&
        split + 1 < to &&
        source[from] === '[' &&
        source[split] === ']' &&
        source[split + 1] === '(' &&
        source[to - 1] === ')'
      ) {
        block.links.push({ from, to, labelTo: split + 1 })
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
