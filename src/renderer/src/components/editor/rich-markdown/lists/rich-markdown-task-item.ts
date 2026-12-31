import { InputRule, renderNestedMarkdownContent, type MarkdownToken } from '@tiptap/core'
import { taskAttributes, taskSymbol, setTaskSymbol } from './rich-markdown-task-state'
import { translate } from '@/i18n/i18n'
import { TaskItem } from '@tiptap/extension-list'
import { NodeRange } from '@tiptap/pm/model'
import { renderListItem, separateFromText } from './rich-markdown-list-item'
import { areJoinableLists, readOrderedTaskListAttrs } from './rich-markdown-ordered-task-list'

const RichMarkdownTaskItem = TaskItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      taskMarker: {
        default: null,
        keepOnSplit: false,
        parseHTML: (element) => taskAttributes(element.dataset.taskMarker ?? ' ').taskMarker,
        renderHTML: (attrs) => (attrs.taskMarker ? { 'data-task-marker': attrs.taskMarker } : {})
      }
    }
  },
  addNodeView() {
    const render = this.parent?.()
    if (!render) {
      return null
    }
    return (props) => {
      const view = render(props)
      const item = view.dom
      if (item instanceof HTMLElement) {
        const input = item.querySelector('input')
        // The native two-state handler toggles checked but would leave the extra marker attached.
        input?.addEventListener(
          'change',
          (event) => {
            const marker = item.dataset.taskMarker
            if (!props.editor.isEditable || !marker) {
              return
            }
            event.stopImmediatePropagation()
            setTaskSymbol(props.editor, item, marker === '-' ? ' ' : 'x')
          },
          true
        )
      }
      return view
    }
  },
  addInputRules() {
    return [
      ...(this.parent?.() ?? []),
      // Typing `- ` already made a bullet, and Tiptap's rule only wraps a paragraph outside a list.
      new InputRule({
        find: /^\s*\[([ xX/-])\]\s$/,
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
            { type: this.type, attrs: taskAttributes(match[1]) }
          ])
          for (const edge of [from + item.nodeSize + 2, from]) {
            const { nodeBefore, nodeAfter } = tr.doc.resolve(edge)
            if (areJoinableLists(nodeBefore, nodeAfter)) {
              tr.join(edge)
            }
          }
        }
      })
    ]
  },
  renderMarkdown(node, helpers, context) {
    const checkbox = `[${taskSymbol(node.attrs)}] `
    const { ordered, start, delimiter } = readOrderedTaskListAttrs(context?.meta?.parentAttrs)
    if (ordered) {
      const marker = `${start + (context?.index ?? 0)}${delimiter} `
      return renderListItem(node, helpers, { marker, isOrdered: true, checkbox })
    }
    const mainContent = node.content?.[0]
    const prefix = `- ${checkbox}`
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

/** Joins the wrapped lines of a task in a mixed list, whose first line ends with the key. */
export function createRichMarkdownTaskItem(transportKey: string) {
  return RichMarkdownTaskItem.extend({
    parseMarkdown(token, helpers) {
      const parse = (item: MarkdownToken) => {
        // In a mixed list Tiptap reconstructs a task from raw text. Decode only this document's key.
        const prefix = item.text?.startsWith(transportKey)
          ? item.text[transportKey.length]
          : undefined
        const transported = prefix === '/' || prefix === '-'
        const marker = transported ? prefix : item.taskMarker
        const text = transported ? (item.text?.slice(transportKey.length + 1) ?? '') : ''
        const task = transported ? { ...item, text, tokens: helpers.tokenizeInline?.(text) } : item
        const parsed = TaskItem.config.parseMarkdown?.call(this, task, helpers)
        if (parsed && !Array.isArray(parsed) && (marker === '/' || marker === '-')) {
          return { ...parsed, attrs: { ...parsed.attrs, ...taskAttributes(marker) } }
        }
        return parsed ?? []
      }
      if (!token.text?.endsWith(transportKey)) {
        return parse(token)
      }
      const firstLine = token.text.slice(0, -transportKey.length)
      const [wrapped, ...blocks] = token.nestedTokens ?? []
      const isWrapped = wrapped?.type === 'paragraph'
      const text = isWrapped
        ? `${firstLine}\n${(wrapped.text ?? '').replace(/^[ \t]+/gm, '')}`
        : firstLine
      return parse({
        ...token,
        text,
        tokens: helpers.tokenizeInline?.(text),
        nestedTokens: isWrapped ? blocks : token.nestedTokens
      })
    }
  }).configure({
    a11y: {
      checkboxLabel: (node) => {
        const task = node.firstChild?.textContent ?? ''
        if (node.attrs.taskMarker === '/') {
          return translate('editor.taskState.progressLabel', 'In progress, {{task}}', { task })
        }
        if (node.attrs.taskMarker === '-') {
          return translate('editor.taskState.cancelledLabel', 'Cancelled, {{task}}', { task })
        }
        return translate('editor.taskState.toggleLabel', 'Toggle task {{task}}', { task })
      }
    }
  })
}
