import MarkdownIt from 'markdown-it'
import { mobileMarkdownMath } from '../math/mobile-markdown-math'

// Block-only parser for code-line detection: skips inline, linkify, CJK, and smartquote passes.
const blockOnlyMarkdown = new MarkdownIt({ html: true, linkify: false })
  .use(mobileMarkdownMath)
  .disable(['inline', 'linkify', 'replacements', 'smartquotes', 'text_join'])

/** The 0-based lines markdown-it reads as code, at any depth. */
export function mobileMarkdownCodeLines(source: string): Set<number> {
  const lines = new Set<number>()
  for (const token of blockOnlyMarkdown.parse(source, {})) {
    if ((token.type === 'fence' || token.type === 'code_block') && token.map) {
      for (let line = token.map[0]; line < token.map[1]; line += 1) {
        lines.add(line)
      }
    }
  }
  return lines
}
