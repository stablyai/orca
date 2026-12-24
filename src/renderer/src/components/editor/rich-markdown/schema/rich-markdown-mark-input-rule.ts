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
    // Formatting cannot start inside a link and end after it, as from `[_id](url)` to a later underscore.
    const opener = doc.nodeAt(range.from + match[0].search(/\S/))
    const openerLink = opener?.marks.find((mark) => mark.type.name === 'link')
    if (openerLink && !openerLink.isInSet(marks)) {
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
