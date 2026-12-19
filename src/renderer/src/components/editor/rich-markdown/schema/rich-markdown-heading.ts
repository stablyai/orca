import { Heading } from '@tiptap/extension-heading'
import { escapeParagraphBlockStarts } from './rich-markdown-paragraph'

// Why: marked (the rich editor's parser) strips a trailing `#` run only after a space, so escape just that case;
// tab-separated runs already round-trip unchanged.
const CLOSING_SEQUENCE = / (#+[ \t]*)$/
const SETEXT_UNDERLINES: Record<number, string> = { 1: '===', 2: '---' }

export const RichMarkdownHeading = Heading.extend({
  renderMarkdown: (node, helpers, ctx) => {
    const atx = Heading.config.renderMarkdown?.(node, helpers, ctx) ?? ''
    const underline = SETEXT_UNDERLINES[Number(node.attrs?.level)]
    // Why: only list containers raise ctx.level. A setext heading in a list item does not reopen as a heading yet,
    // so list items keep the ATX output (#60091).
    if (underline && !ctx?.level && atx.includes('\n')) {
      // An ATX heading ends at its first line break, so multi-line text needs the setext form.
      // Why: escape before trimming so the raw-node line mask still matches the rendered lines. Drop leading
      // indentation first (keeping its newlines) so a 4-space `    # x` is escaped like the `# x` it becomes.
      const rendered = helpers
        .renderChildren(node.content ?? [])
        .replace(/^[ \t\n]+/, (lead) => lead.replace(/[^\n]/g, ''))
      const text = escapeParagraphBlockStarts(rendered, node.content, helpers, {
        setext: true
      }).replace(/^[ \t\n]+|[ \t\n]+$/g, '')
      if (text.includes('\n')) {
        return `${text}\n${underline}`
      }
    }
    return atx.replace(CLOSING_SEQUENCE, ' \\$1')
  }
})
