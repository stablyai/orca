import { htmlOpening } from '../../../../../../../shared/native-chat/input/composer/native-chat-markdown-html'
import {
  closesFence,
  fencedLines,
  openingFence,
  type FencedBlock
} from '../../../../../../../shared/native-chat/input/composer/native-chat-markdown-lines'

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

/** What ends the HTML block a line opens, when the block runs on through blank lines past that
 *  line: comments, processing instructions, declarations, CDATA, and script, pre, style and
 *  textarea elements. */
function htmlBlockEnd(line: string): RegExp | null {
  const closes = htmlOpening(line)?.[1]
  return closes && !closes.test(line) ? closes : null
}

/** Blank-line separated blocks, with every fenced code block as its own chunk. An HTML block that
 *  runs on through blank lines stays one chunk, so what it holds is never read as Markdown. */
export function* markdownChunks(text: string): Generator<MarkdownChunk> {
  let open: MarkdownChunk | null = null
  let code: FencedBlock | null = null
  let html: RegExp | null = null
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
        html = null
      }
      open!.to = line.end
      if (closes) {
        yield open!
        open = null
        code = null
      }
    } else if (line.text.trim() === '' && !html) {
      if (open) {
        yield open
      }
      open = null
    } else {
      if (open) {
        open.to = line.end
      } else {
        open = { kind: 'markdown', line: index, from: line.start, to: line.end }
      }
      html = html ? (html.test(line.text) ? null : html) : htmlBlockEnd(line.text)
    }
  }
  if (open) {
    yield open
  }
}

/** A code chunk's fences, language and body. */
export function codeBlock(text: string, chunk: MarkdownChunk): CodeBlock {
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
