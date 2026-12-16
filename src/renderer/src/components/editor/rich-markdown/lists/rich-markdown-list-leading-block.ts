import { Node, type JSONContent, type MarkdownRendererHelpers } from '@tiptap/core'

export const ListLeadingBlock = Node.create({
  name: 'listLeadingBlock',
  content: 'block+',
  // A required attribute keeps ProseMirror from inserting this wrapper during normal list commands.
  addAttributes: () => ({ blockFirst: { isRequired: true, rendered: false } }),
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
