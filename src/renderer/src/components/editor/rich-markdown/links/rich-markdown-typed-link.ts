import type { InputRule } from '@tiptap/core'
import { Mark, type MarkType, type Node } from '@tiptap/pm/model'

// A label with math loses its link on reading, and one that ends in a backslash is not closed.
const UNSTABLE_LABEL = /^\[[^\]]*\$[^\s\d][^\]]*\$|\\\]\(/
// Escapes, HTML, code, doc links and a scheme written with an entity mean something else in Markdown, as does a title
// that runs on into a later quote.
const UNSTABLE_TARGET = /\]\((?:.*(?:[\\<`]|\[\[)|[^/?#\s]*&#?\w+;|\S+\s+(["']).*\1.*\1\)$)/
// After these at the start of a line, the next space or Enter would start a block and drop the link.
const BLOCK_MARKER_LABEL = /^\s*\[(?:[-—+*>_]+|(?:`{3}|~{3})[a-z]*|#+|\d+\.|\[[(|x])$/
const INDEXED_VALUE = /(?:[\p{Script=Latin}\d$)\]]_*|\?\.)$/u

/** Whether a link would lose a character of its address, or the address of another link. */
function losesAddress(doc: Node, from: number, labelEnd: number, to: number, type: MarkType) {
  const surroundingLink = type.isInSet(doc.nodeAt(from)!.marks)
  let addressMarks: readonly Mark[] | undefined
  let loses = false
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) {
      return
    }
    const link = type.isInSet(node.marks)
    // A pasted or typed url shows its address, so its own link can go.
    const shown =
      link && node.text!.includes(link.attrs.href.replace(/^(?:https?:\/\/|mailto:)/i, ''))
    loses ||= link !== undefined && !shown && !(surroundingLink && link.eq(surroundingLink))
    if (pos + node.nodeSize > labelEnd) {
      // Formatting that starts or ends here took its delimiters out of the address.
      const marks = type.removeFromSet(node.marks)
      addressMarks ??= marks
      loses ||= !Mark.sameSet(addressMarks, marks)
    }
  })
  return loses
}

/** Whether typed `[text](url)` must stay text, because a link would change or lose some of it. */
export function typedLinkStaysText(
  { state, range, match }: Parameters<InputRule['handler']>[0],
  type: MarkType
): boolean {
  if (UNSTABLE_LABEL.test(match[0]) || UNSTABLE_TARGET.test(match[0])) {
    return true
  }
  const { doc } = state
  const labelStart = doc.resolve(range.from)
  const labelEnd = range.from + match[0].indexOf('](')
  const line = doc.textBetween(labelStart.start(), labelEnd)
  // An odd number of `$$` leaves a formula open.
  if (BLOCK_MARKER_LABEL.test(line) || line.split('$$').length % 2 === 0) {
    return true
  }
  if (losesAddress(doc, range.from, labelEnd, range.to, type)) {
    return true
  }
  // Text like `handlers[0](event)` is code, unless a link or a full address shows otherwise.
  const before = labelStart.nodeBefore
  return (
    before !== null &&
    INDEXED_VALUE.test(before.text ?? '') &&
    !type.isInSet(before.marks) &&
    !/^[a-z]+:/i.test(match.data?.href)
  )
}
