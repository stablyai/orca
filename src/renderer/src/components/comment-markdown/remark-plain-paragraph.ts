import type { Root } from 'mdast'
import type { Processor } from 'unified'
import type { Position } from 'unist'
import { plainMarkdownParagraphText } from '../../../../shared/markdown/plain-markdown-paragraph'

function position(offset: number, line: number, lineStart: number): Position {
  return {
    start: { line: 1, column: 1, offset: 0 },
    end: { line, column: offset - lineStart + 1, offset }
  }
}

function plainParagraph(source: string, value: string): Root {
  let line = 1
  let lineStart = 0
  for (let i = value.indexOf('\n'); i !== -1; i = value.indexOf('\n', lineStart)) {
    line++
    lineStart = i + 1
  }
  // The paragraph includes trailing spaces. Only the root includes a final newline.
  const paragraphEnd = source.endsWith('\n') ? source.length - 1 : source.length
  return {
    type: 'root',
    position:
      source.length === paragraphEnd
        ? position(paragraphEnd, line, lineStart)
        : position(source.length, line + 1, source.length),
    children: [
      {
        type: 'paragraph',
        position: position(paragraphEnd, line, lineStart),
        children: [{ type: 'text', value, position: position(value.length, line, lineStart) }]
      }
    ]
  }
}

// The grammar can still recognize GFM bare links or extension syntax in plain text.
export function remarkPlainParagraph(
  this: Processor,
  options: { markers?: readonly string[] }
): void {
  const parse = this.parser
  if (!parse) {
    return
  }
  this.parser = (source, file) => {
    const value = plainMarkdownParagraphText(source, true)
    return value !== null && !options.markers?.some((marker) => source.includes(marker))
      ? plainParagraph(source, value)
      : parse(source, file)
  }
}
