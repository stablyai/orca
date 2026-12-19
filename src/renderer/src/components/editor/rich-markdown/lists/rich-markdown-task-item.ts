import { renderNestedMarkdownContent } from '@tiptap/core'
import { TaskItem } from '@tiptap/extension-list'

function orderedListStart(parentAttrs: unknown): number {
  if (
    typeof parentAttrs === 'object' &&
    parentAttrs !== null &&
    'start' in parentAttrs &&
    typeof parentAttrs.start === 'number' &&
    Number.isFinite(parentAttrs.start)
  ) {
    return parentAttrs.start
  }
  return 1
}

export const RichMarkdownTaskItem = TaskItem.extend({
  renderMarkdown(node, helpers, context) {
    const mainContent = node.content?.[0]
    const checkbox = `[${node.attrs?.checked ? 'x' : ' '}] `
    if (context?.parentType === 'orderedList') {
      // Why: an ordered task keeps its number; nested lines align under the number, not the checkbox.
      const marker = `${orderedListStart(context.meta?.parentAttrs) + (context.index ?? 0)}. `
      return renderNestedMarkdownContent(
        node,
        {
          ...helpers,
          renderChildren(children) {
            const markdown = helpers.renderChildren(children)
            return Array.isArray(children) && children.length === 1 && children[0] === mainContent
              ? `${checkbox}${markdown.replaceAll('\n', `\n${' '.repeat(marker.length)}`)}`
              : markdown
          }
        },
        marker,
        context,
        { alignNestedToPrefix: true }
      )
    }
    const prefix = `- ${checkbox}`
    return renderNestedMarkdownContent(
      node,
      {
        ...helpers,
        renderChildren(children) {
          const markdown = helpers.renderChildren(children)
          return Array.isArray(children) && children.length === 1 && children[0] === mainContent
            ? markdown.replaceAll('\n', `\n${helpers.indent('')}`)
            : markdown
        }
      },
      prefix
    )
  }
})
