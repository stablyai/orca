import type { editor } from 'monaco-editor'
import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '#shared/markdown/markdown-code-span-scanner'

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
  const scanner = createMarkdownCodeSpanScanner(content)
  for (let i = content.indexOf('`'); i !== -1 && decorations.length < 500;) {
    const start = skipMarkdownBacktickRun(content, i)
    const end = scanner.findSpanEnd(i)
    const stop = end === null ? start : end - (start - i)
    i = content.indexOf('`', end ?? start)
    if (stop - start > 9 || content[start] !== '#') {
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
