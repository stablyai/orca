import type { InputRule } from '@tiptap/core'
import { Mark, type MarkType, type Node } from '@tiptap/pm/model'

type TypedLink = Parameters<InputRule['handler']>[0]

// A label with math loses its link on reading, and one that ends in a backslash is not closed.
const UNSTABLE_LABEL = /^\[[^\]]*(?:\$[^\s\d\]][^\]]*\$|\\\]\()/
// Escapes, HTML, code, doc links, curly quotes and a scheme written with an entity mean something else in Markdown, as
// does a title that runs on into a later quote.
const UNSTABLE_TARGET = /\]\((?:.*(?:[\\<`“‘]|\[\[)|[^/?#\s]*&#?\w+;|\S+\s+(["']).*\1.*\1\)$)/
// After these at the start of a line, the next space or Enter would start a block and drop the link.
const BLOCK_MARKER_LABEL = /^\s*\[\s*(?:[-—+*>_]+|(?:`{3}|~{3})[a-z]*|#+|\d+\.|\[[(|x])$/
const INDEXED_VALUE = /(?:[\p{Script=Latin}\d$)\]]_*|\?\.)$/u

/** Whether a text node has a link whose address is not in the text, so removing the link would lose it. */
export function hidesLinkAddress(node: Node, type: MarkType): boolean {
  const link = type.isInSet(node.marks)
  return (
    link !== undefined &&
    !node.text?.includes(link.attrs.href.replace(/^(?:https?:\/\/|mailto:)/i, ''))
  )
}

/** Whether a link's text starts with the url or email that made it, so what follows was typed after an autolink. */
export function startsWithAutolink(text: string, link: Mark): boolean {
  const { href } = link.attrs
  const shown = href.replace(/^(?:mailto:|http:\/\/(?=www\.))/i, '')
  return /^[a-z][a-z\d+.-]*:/i.test(href) && (text.startsWith(href) || text.startsWith(shown))
}

/** Whether a link would lose a character of its address, or the address of another link. */
function losesAddress({ state, range }: TypedLink, labelEnd: number, type: MarkType): boolean {
  const { doc, storedMarks, selection } = state
  const opening = doc.nodeAt(range.from)?.marks ?? []
  const surroundingLink = type.isInSet(opening)
  const typingMarks = type.removeFromSet(storedMarks ?? selection.$from.marks())
  const hasTypingMarks = (marks: readonly Mark[]) =>
    Mark.sameSet(type.removeFromSet(marks), typingMarks)
  // Formatting that starts or ends in the address already took its delimiters out of it.
  let loses = !hasTypingMarks(opening)
  doc.nodesBetween(range.from, range.to, (node, pos) => {
    if (!node.isText) {
      return
    }
    loses ||= pos + node.nodeSize > labelEnd && !hasTypingMarks(node.marks)
    loses ||= hidesLinkAddress(node, type) && !surroundingLink?.isInSet(node.marks)
  })
  return loses
}

/** Whether typed `[text](url)` must stay text, because a link would change or lose some of it. */
export function typedLinkStaysText(typed: TypedLink, type: MarkType): boolean {
  const { state, range, match } = typed
  if (UNSTABLE_LABEL.test(match[0]) || UNSTABLE_TARGET.test(match[0])) {
    return true
  }
  const labelStart = state.doc.resolve(range.from)
  const labelEnd = range.from + match[0].indexOf('](')
  const line = state.doc.textBetween(labelStart.start(), labelEnd)
  // An odd number of `$$` leaves a formula open.
  if (BLOCK_MARKER_LABEL.test(line) || line.split('$$').length % 2 === 0) {
    return true
  }
  if (losesAddress(typed, labelEnd, type)) {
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
