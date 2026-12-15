import { parseTree, type Node } from 'jsonc-parser'

/** Match JSONC value parsing: the last property with a name is the active one. */
export function findActiveJsonNode(
  tree: Node | undefined,
  path: readonly string[]
): Node | undefined {
  let node = tree
  for (const key of path) {
    node =
      node?.type === 'object'
        ? node.children?.findLast((property) => property.children?.[0]?.value === key)
            ?.children?.[1]
        : undefined
  }
  return node
}

/** The offset of the first character after spaces and comments from `index`. */
export function skipTrivia(text: string, index: number): number {
  let at = index
  while (at < text.length) {
    if (/\s/.test(text[at]!)) {
      at += 1
    } else if (text.startsWith('//', at)) {
      const end = text.indexOf('\n', at)
      at = end === -1 ? text.length : end
    } else if (text.startsWith('/*', at)) {
      const end = text.indexOf('*/', at + 2)
      at = end === -1 ? text.length : end + 2
    } else {
      break
    }
  }
  return at
}

/** Widens [start, end) to its whole lines when nothing else shares them. */
function wholeLines(text: string, start: number, end: number): [number, number] {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const newline = text.indexOf('\n', end)
  const lineEnd = newline === -1 ? text.length : newline + 1
  const before = text.slice(lineStart, start)
  const after = text.slice(end, lineEnd)
  return before.trim() === '' && after.trim() === '' ? [lineStart, lineEnd] : [start, end]
}

/**
 * Removes the object property at `path` with its separating comma, taking its whole lines when it
 * has them to itself, so the rest of the text (indentation, comments, key order) stays as written.
 * Returns the text unchanged when the property isn't there.
 */
export function removeJsonProperty(text: string, path: readonly string[]): string {
  return path.length === 0 ? text : removeJsonProperties(text, path.slice(0, -1), [path.at(-1)!])
}

/** `removeJsonProperty` for each of `names` in the object at `path`, from one parse. */
export function removeJsonProperties(
  text: string,
  path: readonly string[],
  names: readonly string[]
): string {
  if (names.length === 0) {
    return text
  }
  const tree = parseTree(text, [], { allowTrailingComma: true })
  const object = findActiveJsonNode(tree, path)
  const siblings = object?.type === 'object' ? object.children : undefined
  if (!siblings) {
    return text
  }
  // Keep shadowed user values; only the last property is the one the reader inspected.
  const wanted = new Set(names)
  const removing: number[] = []
  for (let index = siblings.length - 1; index >= 0 && wanted.size > 0; index--) {
    const property = siblings[index]!
    const key = property.children?.length === 2 ? property.children[0]!.value : undefined
    if (typeof key === 'string' && wanted.delete(key)) {
      removing.push(index)
    }
  }
  // Last first, so every offset still to be used lies before the text already cut.
  let next = text
  for (const index of removing) {
    next = removeJsonNode(next, siblings[index]!, siblings[index - 1])
  }
  return next
}

/** Removes the property at `path` only while its value is `{}` with nothing inside, not even a comment. */
export function removeEmptyJsonObjectProperty(text: string, path: readonly string[]): string {
  const tree = parseTree(text, [], { allowTrailingComma: true })
  const value = path.length > 0 ? findActiveJsonNode(tree, path) : undefined
  const property = value?.parent
  const siblings = property?.parent?.children
  if (
    value?.type !== 'object' ||
    property?.type !== 'property' ||
    !siblings ||
    text.slice(value.offset + 1, value.offset + value.length - 1).trim() !== ''
  ) {
    return text
  }
  return removeJsonNode(text, property, siblings[siblings.indexOf(property) - 1])
}

/**
 * Removes `node`, an object property or array element, with one separating comma, keeping the
 * comments around it. `previous` is its preceding sibling, whose comma goes when `node` is last.
 */
export function removeJsonNode(text: string, node: Node, previous: Node | undefined): string {
  const start = node.offset
  const end = node.offset + node.length
  const afterValue = skipTrivia(text, end)
  if (text[afterValue] === ',' || !previous) {
    const comma = text[afterValue] === ',' ? afterValue : -1
    // A comment between the value and its comma stays; only the comma itself goes.
    const commentBeforeComma = comma !== -1 && text.slice(end, comma).trim() !== ''
    const [from, lineEnd] = wholeLines(
      text,
      start,
      comma === -1 || commentBeforeComma ? end : comma + 1
    )
    let to = lineEnd
    // Inline, the text around it keeps one space, not two.
    while (from === start && (text[to] === ' ' || text[to] === '\t')) {
      to += 1
    }
    return commentBeforeComma
      ? text.slice(0, from) + text.slice(to, comma) + text.slice(comma + 1)
      : text.slice(0, from) + text.slice(to)
  }
  // The last property: its comma is the one after the previous property.
  const comma = skipTrivia(text, previous.offset + previous.length)
  if (text[comma] !== ',') {
    return text
  }
  if (/^\s*$/.test(text.slice(comma + 1, start))) {
    return text.slice(0, comma) + text.slice(end)
  }
  const [from, to] = wholeLines(text, start, end)
  return text.slice(0, comma) + text.slice(comma + 1, from) + text.slice(to)
}
