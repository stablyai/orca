import type { Root, RootContent } from 'mdast'
import { nativeChatProseDirection } from '../native-chat-prose-direction'

function proseText(node: RootContent): string {
  if (node.type === 'text') {
    return node.value
  }
  if (
    node.type === 'code' ||
    node.type === 'inlineCode' ||
    node.type === 'list' ||
    (node.type === 'link' && node.url.startsWith('#orca-native-chat-file'))
  ) {
    return ''
  }
  return 'children' in node ? node.children.map(proseText).join('') : ''
}

export function remarkNativeChatProseDirection(): (tree: Root) => void {
  return (tree) => {
    function visit(node: Root | RootContent): void {
      if (
        node.type === 'paragraph' ||
        node.type === 'heading' ||
        node.type === 'listItem' ||
        node.type === 'tableCell'
      ) {
        node.data = {
          ...node.data,
          hProperties: {
            ...node.data?.hProperties,
            dir: nativeChatProseDirection(proseText(node))
          }
        }
      }
      if ('children' in node) {
        node.children.forEach(visit)
      }
    }
    visit(tree)
  }
}
