import { Heading } from '@tiptap/extension-heading'
import { encodeEdgeSpaces } from './rich-markdown-prose-entities'

// Why: marked (the rich editor's parser) strips a trailing `#` run only after a space, so escape just that case;
// tab-separated runs already round-trip unchanged.
const CLOSING_SEQUENCE = / (#+[ \t]*)$/

export const RichMarkdownHeading = Heading.extend({
  renderMarkdown(node, helpers, ctx) {
    const renderChildren: typeof helpers.renderChildren = (nodes, separator) =>
      encodeEdgeSpaces(helpers.renderChildren(nodes, separator))
    return (
      Heading.config.renderMarkdown?.call(this, node, { ...helpers, renderChildren }, ctx) ?? ''
    ).replace(CLOSING_SEQUENCE, ' \\$1')
  }
})
