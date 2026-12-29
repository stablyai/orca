import {
  InputRule,
  renderNestedMarkdownContent,
  type MarkdownParseHelpers,
  type MarkdownToken
} from '@tiptap/core'
import { TaskItem } from '@tiptap/extension-list'
import { NodeRange } from '@tiptap/pm/model'
import { separateFromText } from './rich-markdown-list-item'

/** Stands for a line break inside the text of a task in a mixed list. Text files hold no NUL. */
export const WRAPPED_TASK_LINE = '\0'

const parseTaskItem = TaskItem.config.parseMarkdown!

export const RichMarkdownTaskItem = TaskItem.extend({
  parseMarkdown(token: MarkdownToken, helpers: MarkdownParseHelpers) {
    if (!token.text?.includes(WRAPPED_TASK_LINE)) {
      return parseTaskItem(token, helpers)
    }
    const text = token.text
      .split(WRAPPED_TASK_LINE)
      .map((line, index) => (index === 0 ? line : line.trimStart()))
      .join('\n')
    return parseTaskItem({ ...token, text, tokens: helpers.tokenizeInline?.(text) }, helpers)
  },
  addInputRules() {
    return [
      ...(this.parent?.() ?? []),
      // Typing `- ` already made a bullet, and Tiptap's rule only wraps a paragraph outside a list.
      new InputRule({
        find: /^\s*\[([ xX])\]\s$/,
        handler: ({ state, range, match }) => {
          const { doc, schema } = state
          const $typed = doc.resolve(range.from)
          const itemDepth = $typed.depth - 1
          if (
            itemDepth < 2 ||
            $typed.node(itemDepth - 1).type !== schema.nodes.bulletList ||
            $typed.index(itemDepth) !== 0
          ) {
            return
          }
          // Parsed Markdown can hold bullets that don't start with a paragraph; lift and wrap throw on them.
          for (let depth = itemDepth; depth > 0; depth--) {
            const ancestor = $typed.node(depth)
            if (!ancestor.type.validContent(ancestor.content)) {
              return
            }
          }
          const tr = state.tr.delete(range.from, range.to)
          const $start = tr.doc.resolve(range.from)
          const item = $start.node(itemDepth)
          const $end = tr.doc.resolve($start.end(itemDepth))
          tr.lift(new NodeRange($start, $end, itemDepth), itemDepth - 2)

          const { $from } = tr.selection
          const from = $from.before()
          const $to = tr.doc.resolve(from + item.content.size)
          tr.wrap(new NodeRange($from, $to, $from.depth - 1), [
            { type: schema.nodes.taskList },
            { type: this.type, attrs: { checked: match[1] !== ' ' } }
          ])
          for (const edge of [from + item.nodeSize + 2, from]) {
            const { nodeBefore, nodeAfter } = tr.doc.resolve(edge)
            if (nodeBefore?.type === nodeAfter?.type) {
              tr.join(edge)
            }
          }
        }
      })
    ]
  },
  renderMarkdown(node, helpers) {
    const mainContent = node.content?.[0]
    const prefix = `- [${node.attrs?.checked ? 'x' : ' '}] `
    return renderNestedMarkdownContent(
      node,
      {
        ...helpers,
        renderChild: (child, index) =>
          separateFromText(
            helpers.renderChild?.(child, index) ?? helpers.renderChildren([child]),
            child,
            node.content?.[index - 1]
          ),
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
