import type { JSONContent } from '@tiptap/core'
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
function renderCell(
  markdown: string,
  htmlSuperscriptLinks: boolean,
  save: (value: string) => string
): string {
  let result = ''
  let plainStart = 0
  let codeSpans: MarkdownCodeSpanScanner | undefined
  const atomScan = createRawMarkdownAtomScan(markdown, { htmlSuperscriptLinks })
  for (let i = 0; i < markdown.length; i += 1) {
    if (markdown[i] === '`') {
      codeSpans ??= createMarkdownCodeSpanScanner(markdown)
      const end = codeSpans.findSpanEnd(i)
      if (end === null) {
        i = skipMarkdownBacktickRun(markdown, i) - 1
        continue
      }
      result += escapePlainCellPipes(markdown.slice(plainStart, i)).replace(/\0/g, save)
      result += escapePlainCellPipes(markdown.slice(i, end)).replace(/\0| {2,}|[^\S \r\n]/g, save)
      plainStart = end
      i = end - 1
      continue
    }
    const atom = matchRawMarkdownAtomAt(markdown, i, atomScan)
    if (atom) {
      result += (
        escapePlainCellPipes(markdown.slice(plainStart, i)) + markdown.slice(i, atom.end)
      ).replace(/\0/g, save)
      plainStart = atom.end
      i = atom.end - 1
    }
  }
  return result + escapePlainCellPipes(markdown.slice(plainStart)).replace(/\0/g, save)
}

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList'])

// Why: Tiptap passes each block of a multi-block cell on its own, and rendering a bare node renders only its children,
// which drops a list's numbers and runs its items together.
function withListMarkers(nodes: JSONContent | JSONContent[]): JSONContent | JSONContent[] {
  return !Array.isArray(nodes) && LIST_TYPES.has(nodes.type ?? '') ? [nodes] : nodes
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
    renderMarkdown(node, h) {
      // Tiptap collapses whitespace before padding columns. Include literal NULs in the same order.
      let original = ''
      const save = (text: string) => {
        original += text
        return '\0'.repeat(text.length)
      }
      const table = renderTableToMarkdown(node, {
        ...h,
        renderChildren: (nodes, separator) => {
          const markdown = h.renderChildren(withListMarkers(nodes), separator)
          return markdown.includes('|') ||
            (markdown.includes('`') && /  |[^\S \r\n]/.test(markdown))
            ? renderCell(markdown, htmlSuperscriptLinks, save)
            : markdown.replace(/\0/g, save)
        }
      })
      let index = 0
      return original ? table.replace(/\0/g, () => original[index++]) : table
    }
  })
}
