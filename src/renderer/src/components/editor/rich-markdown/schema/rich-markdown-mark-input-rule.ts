import { InputRule, Extension } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Mark, MarkType, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { AddMarkStep, ReplaceStep } from '@tiptap/pm/transform'

type InputRuleProps = Parameters<InputRule['handler']>[0]

/** Whether the range has one of these marks from existing text; text typed next to a link joins that link. */
function rangeHasExistingMark(
  { doc, storedMarks, selection }: EditorState,
  range: { from: number; to: number },
  types: string[],
  ignoreTypingMarks = false
): boolean {
  if (range.from >= range.to) {
    return false
  }
  const typingMarks = ignoreTypingMarks ? [] : (storedMarks ?? selection.$from.marks())
  let found = false
  doc.nodesBetween(range.from, range.to, (node) => {
    found ||= node.marks.some(
      (mark) => types.includes(mark.type.name) && !mark.isInSet(typingMarks)
    )
  })
  return found
}

/** Whether a delimiter that Tiptap would delete is part of an existing link or code span. */
function delimitersAreProtected({ state, range, match }: InputRuleProps): boolean {
  const label = match.at(-1)!
  const labelFrom = range.from + match[0].indexOf(label)
  const opening = { from: range.from + match[0].search(/\S/), to: labelFrom }
  const closing = { from: labelFrom + label.length, to: range.to }
  const openingIsTyped = openerKey.getState(state)?.includes(opening.from) === true
  return (
    rangeHasExistingMark(
      state,
      opening,
      openingIsTyped ? ['code'] : ['link', 'code'],
      !openingIsTyped
    ) || rangeHasExistingMark(state, closing, ['link', 'code'])
  )
}

const delimiter = /[*_~]/g

function linkMark(node: ProseMirrorNode | null | undefined): Mark | undefined {
  return node?.marks.find((mark) => mark.type.name === 'link')
}

function delimiterPositions(
  doc: ProseMirrorNode,
  from: number,
  to: number,
  accept: (node: ProseMirrorNode) => boolean = () => true
): number[] {
  const positions: number[] = []
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || !accept(node)) {
      return
    }
    for (const match of node.text!.matchAll(delimiter)) {
      const at = pos + match.index!
      if (at >= from && at < to) {
        positions.push(at)
      }
    }
  })
  return positions
}

// Delimiters that came from editing or plain text rather than an original link label.
const openerKey = new PluginKey<number[]>('richMarkdownTypedLinkOpeners')
export const typedLinkConversionKey = new PluginKey('richMarkdownTypedLinkConversion')

function initialOpeners(state: EditorState): number[] {
  const link = state.schema.marks.link
  return delimiterPositions(
    state.doc,
    0,
    state.doc.content.size,
    (node) => !link?.isInSet(node.marks)
  )
}

const typedLinkOpeners = new Plugin<number[]>({
  key: openerKey,
  state: {
    init: (_, state) => initialOpeners(state),
    apply(tr, current, oldState, newState) {
      if (!tr.docChanged) {
        return current
      }
      const history = isHistoryTransaction(tr)
      if (
        !history &&
        tr.steps.length === 1 &&
        tr.steps[0] instanceof ReplaceStep &&
        tr.steps[0].from === 0 &&
        tr.steps[0].to === oldState.doc.content.size
      ) {
        return initialOpeners(newState)
      }
      const mapped = current.flatMap((pos) => {
        const result = tr.mapping.mapResult(pos)
        return result.deleted ? [] : [result.pos]
      })
      tr.steps.forEach((step, index) => {
        if (!(step instanceof ReplaceStep)) {
          return
        }
        const map = tr.mapping.maps[index]
        const from = map.map(step.from, -1)
        const to = map.map(step.to, 1)
        if (from >= to) {
          return
        }
        const before = tr.docs[index]
        const after = tr.docs[index + 1] ?? tr.doc
        const later = tr.mapping.slice(index + 1)
        for (const pos of delimiterPositions(after, from, to)) {
          const result = later.mapResult(pos)
          if (result.deleted) {
            continue
          }
          // Delimiters in pasted link markup belong to its label; text joining a live link stays open.
          const link = linkMark(after.nodeAt(pos))
          if (!history && link) {
            const left = step.from > 0 ? linkMark(before.nodeAt(step.from - 1)) : undefined
            const right =
              step.to < before.content.size ? linkMark(before.nodeAt(step.to)) : undefined
            if (!left?.eq(link) && !right?.eq(link)) {
              continue
            }
          }
          mapped.push(result.pos)
        }
      })
      if (!tr.getMeta(typedLinkConversionKey) && !tr.getMeta('appendedTransaction')) {
        return mapped
      }
      const linkRanges: { from: number; to: number }[] = []
      tr.steps.forEach((step, index) => {
        if (step instanceof AddMarkStep && step.mark.type.name === 'link') {
          const later = tr.mapping.slice(index + 1)
          linkRanges.push({ from: later.map(step.from, 1), to: later.map(step.to, -1) })
        }
      })
      return mapped.filter(
        (pos) => !linkRanges.some((range) => pos >= range.from && pos < range.to)
      )
    }
  }
})

export const TypedLinkOpeners = Extension.create({
  name: 'typedLinkOpeners',
  priority: 50,
  addProseMirrorPlugins: () => [typedLinkOpeners]
})

/** At the start of a block a typed delimiter would join the link after it and look like part of its label. */
export function delimiterBeforeLinkRule(type: MarkType): InputRule {
  return new InputRule({
    find: /^[*_~]$/,
    undoable: false,
    handler: ({ state, range, match }) => {
      if (type.isInSet(state.doc.nodeAt(range.to)?.marks ?? [])) {
        state.tr
          .insertText(match[0], range.from, range.to)
          .removeMark(range.from, range.from + match[0].length, type)
      }
    }
  })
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
    if (checkDelimiters && delimitersAreProtected(props)) {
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
