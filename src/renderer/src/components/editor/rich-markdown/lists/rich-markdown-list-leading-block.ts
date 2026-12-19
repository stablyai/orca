import { Node, type JSONContent, type MarkdownRendererHelpers } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { canSplit } from '@tiptap/pm/transform'

export const ListLeadingBlock = Node.create({
  name: 'listLeadingBlock',
  content: 'block+',
  // A required attribute keeps ProseMirror from inserting this wrapper during normal list commands.
  addAttributes: () => ({ blockFirst: { isRequired: true, rendered: false } }),
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { $from, empty } = editor.state.selection
        if (
          !empty ||
          $from.depth < 3 ||
          $from.parent.type.name !== 'heading' ||
          $from.node(-1).type !== this.type ||
          $from.node(-1).childCount !== 1
        ) {
          return false
        }
        const { tr, schema } = editor.state
        const item = $from.node(-2).type
        if ($from.pos === $from.end()) {
          // Start the next item with a normal paragraph and carry any following blocks with it.
          const after = $from.after(-1)
          tr.insert(after, schema.nodes.paragraph.create())
          if (!canSplit(tr.doc, after)) {
            return false
          }
          tr.split(after, 1, [{ type: item }])
          tr.setSelection(TextSelection.create(tr.doc, after + 3))
        } else if ($from.pos === $from.start()) {
          tr.insert($from.before(-2), item.create(null, schema.nodes.paragraph.create()))
        } else {
          if (!canSplit(tr.doc, $from.pos, 3)) {
            return false
          }
          tr.split($from.pos, 3, [{ type: item }])
        }
        editor.view.dispatch(tr.scrollIntoView())
        return true
      }
    }
  },
  parseHTML: () => [
    {
      tag: 'div[data-list-leading-block]',
      context: 'listItem/|taskItem/',
      getAttrs: () => ({ blockFirst: true })
    }
  ],
  renderHTML: () => ['div', { 'data-list-leading-block': '', class: 'contents' }, 0],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content ?? [])
})

export const NESTED_LIST_ITEM_CONTENT = '(paragraph | listLeadingBlock) block*'

export function unwrapLeadingBlock(item: JSONContent): JSONContent {
  const first = item.content?.[0]
  return first?.type === ListLeadingBlock.name && first.content && item.content
    ? { ...item, content: [...first.content, ...item.content.slice(1)] }
    : item
}

export function indentFirstBlock(
  item: JSONContent,
  helpers: MarkdownRendererHelpers
): MarkdownRendererHelpers {
  const mainContent = item.content?.[0]
  return {
    ...helpers,
    renderChildren(children, separator) {
      const markdown = helpers.renderChildren(children, separator)
      if (!Array.isArray(children) || children.length !== 1 || children[0] !== mainContent) {
        return markdown
      }
      // A bullet followed by three more dashes is one top-level thematic break.
      return mainContent?.type === 'horizontalRule'
        ? '***'
        : markdown.replaceAll('\n', `\n${helpers.indent('')}`)
    }
  }
}
