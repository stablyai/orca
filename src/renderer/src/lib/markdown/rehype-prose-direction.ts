import type { Root, RootContent } from 'hast'
import { ANY_LETTER_PATTERN } from '../../../../shared/text/first-strong-text-direction'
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

function proseText(node: RootContent, withLinks: boolean): string {
  if (node.type === 'text') {
    return node.value
  }
  if (
    node.type !== 'element' ||
    LITERAL_TAGS.has(node.tagName) ||
    (!withLinks && node.tagName === 'a') ||
    (node.tagName === 'a' &&
      typeof node.properties.href === 'string' &&
      /^(?:file:|#orca-native-chat-file)/.test(node.properties.href))
  ) {
    return ''
  }
  return node.children.map((child) => proseText(child, withLinks)).join('')
}

// Why: a link label inside a sentence follows the sentence; a block made only of links follows the labels.
function blockText(node: RootContent): string {
  const text = proseText(node, false)
  return ANY_LETTER_PATTERN.test(text) ? text : proseText(node, true)
}

export function rehypeProseDirection(): (tree: Root) => void {
  return (tree) => {
    function visit(node: Root | RootContent): void {
      if (node.type === 'element') {
        if (LITERAL_TAGS.has(node.tagName) && node.tagName !== 'ul' && node.tagName !== 'ol') {
          // Why: the browser's auto direction scans this text too, so literals read left to right explicitly.
          node.properties.dir = 'ltr'
          return
        }
        if (PROSE_TAGS.has(node.tagName)) {
          const dir = proseDirection(blockText(node))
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
