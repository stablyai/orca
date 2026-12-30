import { parseTree } from 'jsonc-parser'
import { editJsoncPath, findActiveJsonNode } from '#shared/json/jsonc-edit'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'

export class HooksNotAnObjectError extends Error {}

/** Hooks need an object at `path`: an empty value is replaced, anything else is the user's to fix. */
export function withHooksObjectAt(text: string, path: readonly string[]): string {
  const json = withoutByteOrderMark(text)
  const node = findActiveJsonNode(parseTree(json, [], { allowTrailingComma: true }), path)
  if (!node || node.type === 'object') {
    return text
  }
  // Compared as text, so a commented-out hook inside the brackets counts as content.
  if (/^(null|""|\[\s*\])$/.test(json.slice(node.offset, node.offset + node.length))) {
    return editJsoncPath(text, path, {})
  }
  throw new HooksNotAnObjectError(
    `"${path.join('.')}" must be an object. Fix or remove it, then try again.`
  )
}
