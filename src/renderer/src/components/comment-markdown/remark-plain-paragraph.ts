import type { Root } from 'mdast'
import type { Processor } from 'unified'

const SIMPLE_LINE = /^\p{L}[\p{L}\p{M}\p{N} .,!?'"“”‘’()、。！？，…—–-]*$/u

function plainParagraph(source: string): Root {
  // Markdown includes trailing spaces in the paragraph position and excludes them from its text.
  const value = source.endsWith(' ') ? source.trimEnd() : source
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
  this.parser = (source, file) =>
    SIMPLE_LINE.test(source) &&
    !/www\./i.test(source) &&
    !options.markers?.some((marker) => source.includes(marker))
      ? plainParagraph(source)
      : parse(source, file)
}
