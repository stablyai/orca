import { renderTableToMarkdown, Table } from '@tiptap/extension-table'
import { createRawMarkdownAtomScan, matchRawMarkdownAtomAt } from '../raw-source/raw-markdown-html'
import type { MarkdownCodeSpanScanner } from '../../../../../../shared/markdown/markdown-code-span-runs'
import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '../../../../../../shared/markdown/markdown-code-span-scanner'

const tokenizer = Table.config.markdownTokenizer

const CELL_PIPE = /(?<!\\)((?:\\\\)*)\|/g

function escapePlainCellPipes(markdown: string): string {
  return markdown.replace(CELL_PIPE, '$1\\|')
}

// Why: the reader hides raw-source atoms in envelopes before rows split, so their pipes must not get a backslash.
// Upstream tiptap main escapes every cell pipe, atoms included; recheck when upgrading @tiptap/extension-table.
function escapeCellPipes(markdown: string, htmlSuperscriptLinks: boolean): string {
  let result = ''
  let plainStart = 0
  let codeSpans: MarkdownCodeSpanScanner | undefined
  const atomScan = createRawMarkdownAtomScan(markdown, { htmlSuperscriptLinks })
  for (let i = 0; i < markdown.length; i += 1) {
    if (markdown[i] === '`') {
      codeSpans ??= createMarkdownCodeSpanScanner(markdown)
      i = (codeSpans.findSpanEnd(i) ?? skipMarkdownBacktickRun(markdown, i)) - 1
      continue
    }
    const atom = matchRawMarkdownAtomAt(markdown, i, atomScan)
    if (atom?.kind === 'link-destination') {
      // No envelope hides it, so its pipes are escaped like plain text.
      i = atom.end - 1
    } else if (atom) {
      result += escapePlainCellPipes(markdown.slice(plainStart, i)) + markdown.slice(i, atom.end)
      plainStart = atom.end
      i = atom.end - 1
    }
  }
  return result + escapePlainCellPipes(markdown.slice(plainStart))
}

const RichMarkdownTable = Table.extend({
  markdownTokenizer:
    tokenizer && typeof tokenizer !== 'function'
      ? {
          ...tokenizer,
          start(source) {
            const firstEnd = source.indexOf('\n')
            if (firstEnd === -1) {
              return -1
            }
            const secondEnd = source.indexOf('\n', firstEnd + 1)
            // Upstream tests only two lines, but splits the entire remaining document.
            const prefix = secondEnd === -1 ? source : source.slice(0, secondEnd)
            return typeof tokenizer.start === 'function' ? tokenizer.start(prefix) : -1
          }
        }
      : tokenizer
})

export function createRichMarkdownTable(htmlSuperscriptLinks: boolean) {
  // configure() first so extend() does not link this per-editor child onto the shared module extension.
  return RichMarkdownTable.configure({ resizable: false }).extend({
    renderMarkdown: (node, h) =>
      renderTableToMarkdown(node, {
        ...h,
        renderChildren: (nodes, separator) => {
          const markdown = h.renderChildren(nodes, separator)
          return markdown.includes('|') ? escapeCellPipes(markdown, htmlSuperscriptLinks) : markdown
        }
      })
  })
}
