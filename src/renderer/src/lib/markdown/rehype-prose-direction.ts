import type { Root, RootContent } from 'hast'
import { proseDirection } from '../text/prose-direction'

const PROSE_TAGS = new Set([
  'p',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'th',
  'td',
  'summary',
  'dt',
  'dd'
])
const LITERAL_TAGS = new Set(['pre', 'code', 'kbd', 'samp', 'math', 'ul', 'ol'])

function proseText(node: RootContent): string {
  if (node.type === 'text') {
    return node.value
  }
  if (
    node.type !== 'element' ||
    LITERAL_TAGS.has(node.tagName) ||
    (node.tagName === 'a' &&
      typeof node.properties.href === 'string' &&
      /^(?:file:|#orca-native-chat-file)/.test(node.properties.href))
  ) {
    return ''
  }
  return node.children.map(proseText).join('')
}

export function rehypeProseDirection(): (tree: Root) => void {
  return (tree) => {
    function visit(node: Root | RootContent): void {
      if (node.type === 'element') {
        if (LITERAL_TAGS.has(node.tagName) && node.tagName !== 'ul' && node.tagName !== 'ol') {
          return
        }
        if (PROSE_TAGS.has(node.tagName)) {
          const dir = proseDirection(proseText(node))
          node.properties.dir = dir
          node.properties.dataProseDirection = dir
        }
      }
      if ('children' in node) {
        node.children.forEach(visit)
      }
    }
    visit(tree)
  }
}
