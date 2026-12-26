import type { JSONContent, MarkdownRendererHelpers } from '@tiptap/core'

type RenderChild = NonNullable<MarkdownRendererHelpers['renderChild']>

const DASH_ONLY_FIRST_LINE = /^-[- ]*(?:\n|$)/
const EMPTY_BULLET_FIRST_LINE = /^- *(?:\n|$)/

/** Why: without a blank line, an empty bullet's `- ` or a `---` rule turns the text above into a heading, and a quote takes the `- ` in. */
export function separateDashOnlyLines(item: JSONContent, renderChild: RenderChild): RenderChild {
  return (child, index) => {
    const markdown = renderChild(child, index)
    const previous = item.content?.[index - 1]
    const needsBlankLine =
      previous?.type === 'blockquote'
        ? EMPTY_BULLET_FIRST_LINE.test(markdown)
        : previous?.type === 'paragraph' &&
          previous.content?.length &&
          DASH_ONLY_FIRST_LINE.test(markdown)
    return needsBlankLine ? `\n${markdown}` : markdown
  }
}
