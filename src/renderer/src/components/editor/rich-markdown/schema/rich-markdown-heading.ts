import { Heading } from '@tiptap/extension-heading'

// Why: marked (the rich editor's parser) strips a trailing `#` run only after a space, so escape just that case;
// tab-separated runs already round-trip unchanged.
const CLOSING_SEQUENCE = / (#+[ \t]*)$/

export const RichMarkdownHeading = Heading.extend({
  renderMarkdown: (node, helpers, ctx) =>
    (Heading.config.renderMarkdown?.(node, helpers, ctx) ?? '').replace(CLOSING_SEQUENCE, ' \\$1')
})
