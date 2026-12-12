import type { Element, Root } from 'hast'
import { isInlineCodeHttpUrl } from '../../../../../shared/markdown/inline-code-http-url'
import { NATIVE_CHAT_ITEM_LINK_PROPERTY } from './native-chat-markdown-item-links'

function isItemLinkSpan(node: Element): boolean {
  return node.tagName === 'span' && node.properties?.[NATIVE_CHAT_ITEM_LINK_PROPERTY] != null
}

function linkInlineCode(parent: Root | Element): void {
  parent.children.forEach((child, index) => {
    if (
      child.type !== 'element' ||
      child.tagName === 'a' ||
      child.tagName === 'pre' ||
      isItemLinkSpan(child)
    ) {
      return
    }
    if (child.tagName !== 'code') {
      linkInlineCode(child)
      return
    }
    const [label] = child.children
    if (child.children.length === 1 && label?.type === 'text' && isInlineCodeHttpUrl(label.value)) {
      parent.children[index] = {
        type: 'element',
        tagName: 'a',
        properties: { href: label.value },
        children: [child],
        position: child.position
      }
    }
  })
}

// Raw HTML, Markdown links, and item-link spans keep their authored destinations.
export function rehypeNativeChatInlineCodeLinks(): (tree: Root) => void {
  return linkInlineCode
}
