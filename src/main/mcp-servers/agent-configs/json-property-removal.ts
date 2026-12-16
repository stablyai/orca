import { parseTree } from 'jsonc-parser'
import { findActiveJsonNode, removeJsonNode, skipTrivia } from '../../../shared/json/jsonc-edit'
import { splitByteOrderMark } from '../../../shared/text/byte-order-mark'

export { findActiveJsonNode, removeJsonNode, skipTrivia }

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
  raw: string,
  path: readonly string[],
  names: readonly string[]
): string {
  if (names.length === 0) {
    return raw
  }
  const { bom, text } = splitByteOrderMark(raw)
  const tree = parseTree(text, [], { allowTrailingComma: true })
  const object = findActiveJsonNode(tree, path)
  const siblings = object?.type === 'object' ? object.children : undefined
  if (!siblings) {
    return raw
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
  if (removing.length === 0) {
    return raw
  }
  // Last first, so every offset still to be used lies before the text already cut.
  let next = text
  for (const index of removing) {
    next = removeJsonNode(next, siblings[index]!, siblings[index - 1])
  }
  return bom + next
}

/** Removes the property at `path` only while its value is `{}` with nothing inside, not even a comment. */
export function removeEmptyJsonObjectProperty(raw: string, path: readonly string[]): string {
  const { bom, text } = splitByteOrderMark(raw)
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
    return raw
  }
  return bom + removeJsonNode(text, property, siblings[siblings.indexOf(property) - 1])
}
