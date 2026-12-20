import type { Element } from 'hast'

function integerProperty(value: Element['properties'][string]): number | undefined {
  const parsed = Number.parseInt(String(value), 10)
  return Number.isNaN(parsed) ? undefined : parsed
}

/** The extra start padding that keeps an ordered list's widest marker within the room a
 *  two-digit marker takes: one `ch` per digit past two. Numbers count as the browser does: an
 *  item's own `value`, else one past the previous item. */
export function orderedListWideNumberIndent(node: Element | undefined): string | undefined {
  if (!node) {
    return undefined
  }
  let next = integerProperty(node.properties.start) ?? 1
  let widest = 0
  for (const child of node.children) {
    if (child.type !== 'element' || child.tagName !== 'li') {
      continue
    }
    const number = integerProperty(child.properties.value) ?? next
    widest = Math.max(widest, String(number).length)
    next = number + 1
  }
  return widest > 2 ? `${widest - 2}ch` : undefined
}
