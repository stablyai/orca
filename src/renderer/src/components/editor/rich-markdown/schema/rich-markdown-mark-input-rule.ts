import { isHistoryTransaction, redoDepth, undoDepth } from '@tiptap/pm/history'
import { InputRule, Extension } from '@tiptap/core'
import type { MarkType } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'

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
  const openingIsTyped = openerKey.getState(state)?.positions.includes(opening.from) === true
  return (
    rangeHasExistingMark(
      state,
      opening,
      openingIsTyped ? ['code'] : ['link', 'code'],
      !openingIsTyped
    ) || rangeHasExistingMark(state, closing, ['link', 'code'])
  )
}

// Once text joins an active link its marks cannot distinguish typed openers from literal label text.
type Openers = { positions: number[]; undo: number[][]; redo: number[][] }
const openerKey = new PluginKey<Openers>('richMarkdownTypedLinkOpeners')

const typedLinkOpeners = new Plugin<Openers>({
  key: openerKey,
  props: {
    handleTextInput(view, from, _to, text, insert) {
      if (!/[*_~]/.test(text)) {
        return false
      }
      const tr = insert()
      const openers: number[] = []
      for (const match of text.matchAll(/[*_~]/g)) {
        const pos = from + match.index
        if (view.state.schema.marks.link?.isInSet(tr.doc.nodeAt(pos)?.marks ?? [])) {
          openers.push(pos)
        }
      }
      if (!openers.length) {
        return false
      }
      view.dispatch(tr.setMeta(openerKey, openers))
      return true
    }
  },
  state: {
    init: () => ({ positions: [], undo: [], redo: [] }),
    apply(tr, current, oldState, newState) {
      if (!tr.docChanged) {
        return current
      }
      const { positions, undo, redo } = current
      const depth = undoDepth(newState)
      const previousDepth = undoDepth(oldState)
      if (isHistoryTransaction(tr)) {
        if (depth < previousDepth) {
          return {
            positions: undo.at(-1) ?? [],
            undo: undo.slice(0, -1),
            redo: [...redo, positions]
          }
        }
        return { positions: redo.at(-1) ?? [], undo: [...undo, positions], redo: redo.slice(0, -1) }
      }
      const mapPositions = (saved: number[]): number[] =>
        saved.flatMap((pos) => {
          const result = tr.mapping.mapResult(pos)
          return result.deleted ? [] : [result.pos]
        })
      const mapped = mapPositions(positions)
      const typed: unknown = tr.getMeta(openerKey)
      if (Array.isArray(typed) && typed.every((pos) => typeof pos === 'number')) {
        mapped.push(...typed)
      }
      if (tr.getMeta('addToHistory') === false) {
        return { positions: mapped, undo: undo.map(mapPositions), redo: redo.map(mapPositions) }
      }
      return {
        positions: mapped,
        // A new event can lower the depth when history drops its oldest events.
        undo: depth === previousDepth ? undo : [...undo, positions].slice(-depth),
        redo: redoDepth(newState) ? redo : []
      }
    }
  }
})

// Read history depth after the history plugin has applied the transaction.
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
