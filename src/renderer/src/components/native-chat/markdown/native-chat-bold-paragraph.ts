import type { Element } from 'hast'

export function isBoldOnlyParagraph(node: Element | undefined): boolean {
  if (!node) {
    return false
  }
  let strong = false
  for (const child of node.children) {
    if (child.type === 'text' && child.value.trim() === '') {
      continue
    }
    if (strong || child.type !== 'element' || child.tagName !== 'strong') {
      return false
    }
    strong = true
  }
  return strong
}
