import type { Editor, JSONContent } from '@tiptap/core'

const isLinkedHtml = (node: JSONContent): boolean =>
  node.type === 'rawMarkdownHtmlInline' && !!node.marks?.some((mark) => mark.type === 'link')

/** Tiptap closes every mark before a non-text node, so inline HTML split the link around it. */
export function keepInlineHtmlInsideLinks(editor: Editor, key: string): void {
  const manager = editor.markdown!
  const renderNodes = manager.renderNodes.bind(manager)
  // Alphanumeric stand-in text keeps the link open and needs no escaping; the codec key keeps it unique.
  const standIn = new RegExp(`${key}(\\d+)${key}`, 'g')
  manager.renderNodes = (nodes, ...args) => {
    if (!Array.isArray(nodes) || !nodes.some(isLinkedHtml)) {
      return renderNodes(nodes, ...args)
    }
    const html: string[] = []
    const markdown = renderNodes(
      nodes.map((node) =>
        isLinkedHtml(node)
          ? {
              type: 'text',
              text: `${key}${html.push(node.attrs?.value ?? '') - 1}${key}`,
              marks: node.marks
            }
          : node
      ),
      ...args
    )
    return markdown.replace(standIn, (_, index: string) => html[Number(index)])
  }
}
