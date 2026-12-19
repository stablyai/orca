import type { Element, ElementContent, Root } from 'hast'
import { RTL_LETTER_PATTERN } from '../../../../shared/text/first-strong-text-direction'

const PROSE_TAGS = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'th', 'td', 'summary'])
const LITERAL_TAGS = new Set(['pre', 'code', 'kbd', 'samp', 'math', 'svg', 'script', 'style'])
const HORIZONTAL_ARROW = /[←→↔⇐⇒⇔⟵⟶⟷⬅➡➜➔]/u

function proseText(node: ElementContent): string {
  if (node.type === 'text') {
    return node.value
  }
  if (node.type !== 'element' || LITERAL_TAGS.has(node.tagName) || isList(node)) {
    return ''
  }
  return node.children.map(proseText).join('')
}

function isList(node: Element): boolean {
  return node.tagName === 'ul' || node.tagName === 'ol'
}

function wrapArrows(node: Element): void {
  const children: ElementContent[] = []
  for (const child of node.children) {
    if (child.type === 'element') {
      if (!LITERAL_TAGS.has(child.tagName) && !isList(child)) {
        wrapArrows(child)
      }
      children.push(child)
    } else if (child.type === 'text' && HORIZONTAL_ARROW.test(child.value)) {
      for (const part of child.value.split(/([←→↔⇐⇒⇔⟵⟶⟷⬅➡➜➔])/u)) {
        if (!part) {
          continue
        }
        children.push(
          HORIZONTAL_ARROW.test(part)
            ? {
                type: 'element',
                tagName: 'span',
                properties: { className: ['bidi-arrow'] },
                children: [{ type: 'text', value: part }]
              }
            : { type: 'text', value: part }
        )
      }
    } else {
      children.push(child)
    }
  }
  node.children = children
}

/** In Persian prose an arrow joins Latin words in reading order; a strong right-to-left mark keeps
 *  neighbouring Latin runs from fusing into one left-to-right run that reads backwards. */
export function rehypeBidiArrows(): (tree: Root) => void {
  return (tree) => {
    function visit(node: Root | Element): void {
      if (node.type === 'element') {
        if (LITERAL_TAGS.has(node.tagName)) {
          return
        }
        if (PROSE_TAGS.has(node.tagName) && RTL_LETTER_PATTERN.test(proseText(node))) {
          wrapArrows(node)
        }
      }
      for (const child of node.children) {
        if (child.type === 'element') {
          visit(child)
        }
      }
    }
    visit(tree)
  }
}
