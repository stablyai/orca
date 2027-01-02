import type { editor } from 'monaco-editor'
import { scanCodeBlocks } from '#shared/markdown/markdown-code-mask'
import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '#shared/markdown/markdown-code-span-scanner'

// Keep offsets intact. A nested fence's closer can otherwise open a new top-level
// fence in the inline scanner, hiding the next paragraph's colors.
function maskCodeBlocks(content: string): string {
  if (!/`{3}|~{3}| {4}|\t/.test(content)) {
    return content
  }
  const parts: string[] = []
  let pos = 0
  for (const { start, end } of scanCodeBlocks(content, 'inline')) {
    parts.push(content.slice(pos, start), `${' '.repeat(end - start - 1)}\n`)
    pos = end
  }
  return parts.length ? parts.join('') + content.slice(pos) : content
}

// Monaco already decorates rgb(), hsl() and bare hex. A backtick before # defeats its hex matcher.
export function markdownHexSwatches(
  model: editor.ITextModel,
  content: string
): { decorations: editor.IModelDeltaDecoration[]; rules: string } {
  const decorations: editor.IModelDeltaDecoration[] = []
  // Bound the optional full-document scan and match Monaco’s default 500-swatch limit.
  if (content.length > 100_000 || !/`#[\da-f]{3,8}`/i.test(content)) {
    return { decorations, rules: '' }
  }
  const rules = new Set<string>()
  const prose = maskCodeBlocks(content)
  const scanner = createMarkdownCodeSpanScanner(prose)
  for (let i = prose.indexOf('`'); i !== -1 && decorations.length < 500;) {
    const start = skipMarkdownBacktickRun(prose, i)
    const end = scanner.findSpanEnd(i)
    i = prose.indexOf('`', end ?? start)
    if (end === null || content[start] !== '#') {
      continue
    }
    // The scanner can skip an escaped first backtick in the opening run.
    let stop = end
    while (stop > start && content[stop - 1] === '`') {
      stop--
    }
    if (stop - start > 9) {
      continue
    }
    const hex = content.slice(start, stop)
    if (!/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(hex)) {
      continue
    }
    const { lineNumber, column } = model.getPositionAt(start)
    const name = `markdown-hex-${hex.slice(1)}`
    rules.add(`.monaco-editor .${name} { background-color: ${hex}; cursor: text; }`)
    decorations.push({
      range: {
        startLineNumber: lineNumber,
        startColumn: column,
        endLineNumber: lineNumber,
        endColumn: column + hex.length
      },
      options: {
        before: {
          content: '\u00a0',
          inlineClassName: `${name} colorpicker-color-decoration`,
          inlineClassNameAffectsLetterSpacing: true
        }
      }
    })
  }
  return { decorations, rules: [...rules].join('\n') }
}
