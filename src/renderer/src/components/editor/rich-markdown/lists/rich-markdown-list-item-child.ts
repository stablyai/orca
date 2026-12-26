import type { JSONContent, MarkdownRendererHelpers } from '@tiptap/core'

type RenderChild = NonNullable<MarkdownRendererHelpers['renderChild']>

const DASH_ONLY_FIRST_LINE = /^-[- ]*(?:\n|$)/
const EMPTY_BULLET_FIRST_LINE = /^- *(?:\n|$)/

/** Why: without a blank line, `- ` or `---` makes the text above a heading, and the text or quote above takes in an empty bullet or a list that starts past 1. */
export function separateFromTextAbove(item: JSONContent, renderChild: RenderChild): RenderChild {
  return (child, index) => {
    const markdown = renderChild(child, index)
    const previous = item.content?.[index - 1]
    const isQuote = previous?.type === 'blockquote'
    if (!isQuote && !(previous?.type === 'paragraph' && previous.content?.length)) {
      return markdown
    }
    const needsBlankLine =
      (child.type === 'orderedList' && (child.attrs?.start ?? 1) !== 1) ||
      (isQuote ? EMPTY_BULLET_FIRST_LINE : DASH_ONLY_FIRST_LINE).test(markdown)
    return needsBlankLine ? `\n${markdown}` : markdown
  }
}
