import type { JSONContent } from '@tiptap/core'
import { Heading } from '@tiptap/extension-heading'
import { encodeEdgeSpaces } from './rich-markdown-prose-entities'

// Why: marked (the rich editor's parser) strips a trailing `#` run only after a space, so escape just that case;
// tab-separated runs already round-trip unchanged.
const CLOSING_SEQUENCE = / (#+[ \t]*)$/

// A `#` heading ends at its first line break, so a hard break is saved as `<br>` and a soft one as a space.
const SOFT_BREAK = / ?\n[ \t]*/g

function withInlineBreak(node: JSONContent): JSONContent {
  if (node.text?.includes('\n')) {
    return { ...node, text: node.text.replace(SOFT_BREAK, ' ') }
  }
  return node.type === 'hardBreak'
    ? { ...node, type: 'rawMarkdownHtmlInline', attrs: { value: '<br>' } }
    : node
}

export const RichMarkdownHeading = Heading.extend({
  renderMarkdown(node, helpers, ctx) {
    const renderChildren: typeof helpers.renderChildren = (nodes, separator) =>
      encodeEdgeSpaces(
        helpers.renderChildren(Array.isArray(nodes) ? nodes.map(withInlineBreak) : nodes, separator)
      )
    return (
      Heading.config.renderMarkdown?.call(this, node, { ...helpers, renderChildren }, ctx) ?? ''
    ).replace(CLOSING_SEQUENCE, ' \\$1')
  }
})
