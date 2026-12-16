import { renderNestedMarkdownContent } from '@tiptap/core'
import { TaskItem } from '@tiptap/extension-list'
import {
  indentFirstBlock,
  NESTED_LIST_ITEM_CONTENT,
  unwrapLeadingBlock
} from './rich-markdown-list-leading-block'

export const RichMarkdownTaskItem = TaskItem.extend({
  content() {
    // Outdenting a bullet under a task can turn it into a task.
    return this.options.nested ? NESTED_LIST_ITEM_CONTENT : 'paragraph+'
  },
  renderMarkdown(node, helpers) {
    const item = unwrapLeadingBlock(node)
    // A block on the checkbox line would reopen as literal label text.
    const task =
      item === node ? node : { ...item, content: [{ type: 'paragraph' }, ...(item.content ?? [])] }
    const prefix = `- [${node.attrs?.checked ? 'x' : ' '}] `
    return renderNestedMarkdownContent(task, indentFirstBlock(task, helpers), prefix)
  }
})
