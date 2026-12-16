import type { Root } from 'mdast'
import type { Processor } from 'unified'
import { plainMarkdownParagraphText } from '../../../../shared/markdown/plain-markdown-paragraph'

function plainParagraph(source: string, value: string): Root {
  const position = (offset: number) => ({
    start: { line: 1, column: 1, offset: 0 },
    end: { line: 1, column: offset + 1, offset }
  })
  return {
    type: 'root',
    position: position(source.length),
    children: [
      {
        type: 'paragraph',
        position: position(source.length),
        children: [{ type: 'text', value, position: position(value.length) }]
      }
    ]
  }
}

// The grammar can still recognize GFM bare links or extension syntax on a single line.
export function remarkPlainParagraph(
  this: Processor,
  options: { markers?: readonly string[] }
): void {
  const parse = this.parser
  if (!parse) {
    return
  }
  this.parser = (source, file) => {
    const value = plainMarkdownParagraphText(source)
    return value !== null && !options.markers?.some((marker) => source.includes(marker))
      ? plainParagraph(source, value)
      : parse(source, file)
  }
}
