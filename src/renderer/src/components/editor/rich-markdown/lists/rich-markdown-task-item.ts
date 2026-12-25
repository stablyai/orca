import { renderNestedMarkdownContent } from '@tiptap/core'
import { TaskItem } from '@tiptap/extension-list'
import { readOrderedTaskListAttrs } from './rich-markdown-ordered-task-list'

export const RichMarkdownTaskItem = TaskItem.extend({
  renderMarkdown(node, helpers, context) {
    const mainContent = node.content?.[0]
    const checkbox = `[${node.attrs?.checked ? 'x' : ' '}] `
    const { ordered, start, delimiter } = readOrderedTaskListAttrs(context?.meta?.parentAttrs)
    if (ordered && context?.parentType === 'taskList') {
      // Why: a numbered task keeps its number; nested lines align under the number, as in an ordered list.
      const marker = `${start + (context.index ?? 0)}${delimiter} `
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
