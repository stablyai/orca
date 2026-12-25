import type { InputRule } from '@tiptap/core'
import type { MarkType, Node as ProseMirrorNode } from '@tiptap/pm/model'

type InputRuleProps = Parameters<InputRule['handler']>[0]

const isProtectedMark = (mark: { type: { name: string } }): boolean =>
  mark.type.name === 'link' || mark.type.name === 'code'

/** Whether the range covers an inline leaf node: `%leaf%` placeholder text breaks position alignment. */
export function rangeHasLeafNode(doc: ProseMirrorNode, from: number, to: number): boolean {
  if (from >= to) {
    return false
  }
  let leaf = false
  doc.nodesBetween(from, to, (node) => {
    if (!node.isText && node.isLeaf) {
      leaf = true
    }
  })
  return leaf
}

/** Whether text in the range already has a link or code mark, or the range covers an inline leaf node. */
export function rangeHasProtectedContent(doc: ProseMirrorNode, from: number, to: number): boolean {
  if (from >= to) {
    return false
  }
  let protectedContent = false
  doc.nodesBetween(from, to, (node) => {
    if (!protectedContent) {
      protectedContent = node.isText ? node.marks.some(isProtectedMark) : node.isLeaf
    }
  })
  return protectedContent
}

/**
 * Tiptap deletes only the delimiters around the matched text, so check those ranges: an opening
 * delimiter inside a link or code label, or a closing delimiter inside a link or code span, would
 * delete a character that belongs to that mark.
 */
function delimitersAreProtected(
  doc: ProseMirrorNode,
  range: { from: number; to: number },
  match: InputRuleProps['match']
): boolean {
  const fullMatch = match[0]
  const label = match.at(-1)!
  const labelStart = fullMatch.indexOf(label)
  const labelEnd = labelStart + label.length
  const startSpaces = fullMatch.search(/\S/)
  const prefixFrom = range.from + startSpaces
  const prefixTo = Math.min(range.from + labelStart, range.to)
  const suffixFrom = Math.min(range.from + labelEnd, range.to)
  return (
    rangeHasProtectedContent(doc, prefixFrom, prefixTo) ||
    rangeHasProtectedContent(doc, suffixFrom, range.to)
  )
}

/** Keeps Tiptap's typing rules for marks from changing the text around what they mark. */
export function correctMarkInputRule(
  rule: InputRule,
  type: MarkType,
  { checkDelimiters = true }: { checkDelimiters?: boolean } = {}
): InputRule {
  const { handler } = rule
  rule.handler = (props: InputRuleProps) => {
    const { match, range } = props
    const { doc, storedMarks, selection, tr } = props.state
    const label = match.at(-1)!
    const labelEnd = match[0].indexOf(label) + label.length
    // Text inserted in one go is not in the document yet, and Tiptap would delete what follows instead.
    if (
      labelEnd > range.to - range.from ||
      doc.textBetween(range.from, range.from + labelEnd) !== match[0].slice(0, labelEnd)
    ) {
      return null
    }
    if (
      rangeHasLeafNode(doc, range.from, range.to) ||
      (checkDelimiters && delimitersAreProtected(doc, range, match))
    ) {
      return null
    }
    const marks = storedMarks ?? selection.$from.marks()
    const result = handler(props)
    if (result !== null) {
      // Tiptap takes the next character's marks from the marked text, so a link in it would spread.
      tr.setStoredMarks(type.removeFromSet(marks))
    }
    return result
  }
  return rule
}
