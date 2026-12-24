import type { InputRule } from '@tiptap/core'
import type { MarkType } from '@tiptap/pm/model'

/** Keeps Tiptap's typing rules for marks from changing the text around what they mark. */
export function correctMarkInputRule(rule: InputRule, type: MarkType): InputRule {
  const { handler } = rule
  rule.handler = (props) => {
    const { match, range } = props
    const { doc, storedMarks, selection, tr } = props.state
    const label = match.at(-1)!
    const labelEnd = match[0].indexOf(label) + label.length
    // Text inserted in one go is not in the document yet, and Tiptap would delete what follows instead.
    if (
      range.from + labelEnd > doc.content.size ||
      doc.textBetween(range.from, range.from + labelEnd) !== match[0].slice(0, labelEnd)
    ) {
      return null
    }
    const marks = storedMarks ?? selection.$from.marks()
    // A link label such as `_id` cannot open italic text that ends after it. At the start of a line it may, since text
    // typed there joins the link. `~~` before an email address joins that link too.
    const { nodeBefore, nodeAfter } = doc.resolve(range.from + match[0].search(/\S/))
    const labelLink = nodeAfter?.marks.find((mark) => mark.type.name === 'link')
    if (
      labelLink &&
      nodeBefore &&
      /^\s*[*_]/.test(match[0]) &&
      ![...nodeBefore.marks, ...marks].some((mark) => mark.eq(labelLink))
    ) {
      return null
    }
    const result = handler(props)
    if (result !== null) {
      // Tiptap takes the next character's marks from the marked text, so a link in it would spread.
      tr.setStoredMarks(type.removeFromSet(marks))
    }
    return result
  }
  return rule
}
