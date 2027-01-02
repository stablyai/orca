import { createDocument, type Editor } from '@tiptap/core'
import { Fragment, Slice, type Node as PmNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { ReplaceAroundStep, ReplaceStep } from '@tiptap/pm/transform'
import { diffArrays } from 'diff'
import { fillEmptyListItems } from '../schema/rich-markdown-normalize'
import { readTrailingScaffold } from '../schema/rich-markdown-trailing-paragraph'
import { getUndoableChanges, type DocumentRange } from '../schema/rich-markdown-undoable-changes'

/** What differs, in document order and in positions of the old document. */
type DocumentChanges = {
  ranges: (DocumentRange & { slice: Slice })[]
  /** Nodes whose content stays or is in `ranges`; `node` has the new attributes. */
  attributes: (DocumentRange & { node: PmNode })[]
  /** Where a change made here may be the same one: changed text, edges of changed blocks, nodes with new attributes. */
  touched: DocumentRange[]
}

/** Where a place of the old document is now. Side 1 puts it behind text that was added right there, -1 before. */
type FollowText = (position: number, side?: -1 | 1) => number

/** Neighbouring siblings that all match one by one, or none does. */
type SiblingRun = { isMatch: boolean; old: readonly PmNode[]; next: readonly PmNode[] }

const FOLLOW_TEXT_META = 'richMarkdownFollowText'

// Past this many, everything from the first to the last changed sibling counts as one range.
const MAX_CHANGED_SIBLINGS = 100
// Each step copies the siblings around it; past this many, replacing the document is cheaper.
const MAX_STEPS = 100

/**
 * Loads `markdown` by replacing only what differs, so undo steps and nodes elsewhere survive.
 * Returns where a position in the old document is in the new one.
 */
export function replaceChangedRichMarkdown(editor: Editor, markdown: string): FollowText {
  const { state } = editor.view
  const { doc } = state
  const loaded = loadedDocument(editor, state, markdown)
  const scaffold = readTrailingScaffold(state)
  // The empty paragraph shown below a final block is in no file, so it is not a difference.
  const current = scaffold ? doc.cut(0, doc.content.size - scaffold.nodeSize) : doc
  const changes = documentChanges(current, loaded)
  let target = loaded
  if (scaffold && loaded.lastChild?.type !== scaffold.type) {
    target = loaded.copy(loaded.content.addToEnd(scaffold))
  } else if (scaffold) {
    changes.ranges.push({ from: current.content.size, to: doc.content.size, slice: Slice.empty })
  }
  const isTooMany = changes.ranges.length + changes.attributes.length > MAX_STEPS
  const transaction =
    isTooMany || wouldUndoTwice(state, changes)
      ? replaceDocument(state, loaded)
      : (changesTransaction(state, target, changes) ?? replaceDocument(state, loaded))
  const followText: FollowText = (position, side = -1) =>
    positionAfterChanges(position, side, changes)
  // Exclude other views’ edits/reloads from this view’s undo so it cannot revert or resurrect their text.
  editor.view.dispatch(
    transaction
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
      .setMeta('preventAutolink', true)
      .setMeta(FOLLOW_TEXT_META, followText)
  )
  return followText
}

/** Where a place is after `transactions`; a reload can replace the whole document, and knows where its text went. */
export function positionAfterTransactions(
  transactions: readonly Transaction[],
  position: number,
  side: -1 | 1
): number {
  return transactions.reduce((place, transaction) => {
    const followText: FollowText | undefined = transaction.getMeta(FOLLOW_TEXT_META)
    return followText ? followText(place, side) : transaction.mapping.map(place, side)
  }, position)
}

/** Where a passage is after `transactions`, or null when its words are gone or others. */
export function passageAfterTransactions(
  transactions: readonly [Transaction, ...Transaction[]],
  { from, to }: DocumentRange
): DocumentRange | null {
  // A caret stays before text added there, as the editor's own does.
  const start = positionAfterTransactions(transactions, from, from < to ? 1 : -1)
  const end = Math.max(start, positionAfterTransactions(transactions, to, -1))
  const words = transactions[0].before.textBetween(from, to, '\n', '\ufffc')
  const { doc } = transactions.at(-1) ?? transactions[0]
  // A full reload leaves the editor's own last line out and adds it again, so a place in it is counted twice.
  const isSame = end <= doc.content.size && doc.textBetween(start, end, '\n', '\ufffc') === words
  return isSame ? { from: start, to: end } : null
}

/** The document that `setContent` makes of `markdown`, with lists repaired as on the first load. */
function loadedDocument(editor: Editor, state: EditorState, markdown: string): PmNode {
  const parsed = createDocument(editor.markdown!.parse(markdown), editor.schema)
  return fillEmptyListItems(state.tr.replaceWith(0, state.doc.content.size, parsed).doc)
}

/** Whether undo or redo could repeat or revert, in the new content, what that content already settles. */
function wouldUndoTwice(state: EditorState, { touched }: DocumentChanges): boolean {
  return getUndoableChanges(state).some((change) =>
    touched.some(({ from, to }) => from <= change.to && to >= change.from)
  )
}

function replaceDocument(state: EditorState, loaded: PmNode): Transaction {
  return state.tr.replaceWith(0, state.doc.content.size, loaded.content)
}

function changesTransaction(
  state: EditorState,
  target: PmNode,
  { ranges, attributes }: DocumentChanges
): Transaction | null {
  const { tr } = state
  for (const { from, to, node } of attributes) {
    const wrapper = new Slice(Fragment.from(node.copy()), 0, 0)
    tr.maybeStep(new ReplaceAroundStep(from, to, from + 1, to - 1, wrapper, 1, true))
  }
  for (const { from, to, slice } of ranges.toReversed()) {
    tr.maybeStep(new ReplaceStep(from, to, slice))
  }
  return tr.doc.eq(target) ? tr : null
}

function positionAfterChanges(position: number, side: -1 | 1, { ranges }: DocumentChanges): number {
  let shift = 0
  for (const { from, to, slice } of ranges) {
    if (position < from || (position === from && side < 0)) {
      break
    }
    if (position < to) {
      return from + shift + Math.min(position - from, slice.size)
    }
    shift += slice.size - (to - from)
  }
  return position + shift
}

function documentChanges(current: PmNode, loaded: PmNode): DocumentChanges {
  const changes: DocumentChanges = { ranges: [], attributes: [], touched: [] }

  const compareContent = (old: PmNode, next: PmNode, pos: number, nextPos: number): void => {
    if (old.inlineContent) {
      addRange(old.content, next.content, pos, nextPos)
      return
    }
    let index = 0
    for (const run of siblingRuns(old.children, next.children, (a, b) => a.eq(b))) {
      if (!run.isMatch) {
        const rangeCount = changes.ranges.length
        compareRun(run, pos, nextPos)
        if (changes.ranges.length > rangeCount) {
          addTouchedEdges(run, old.children, index, pos)
        }
      }
      index += run.old.length
      pos += sizeOf(run.old)
      nextPos += sizeOf(run.next)
    }
  }

  const compareRun = (run: SiblingRun, pos: number, nextPos: number): void => {
    const isPaired = run.old.length === run.next.length && run.old.length <= MAX_CHANGED_SIBLINGS
    // Beside an added or removed block, a changed list or table still finds its counterpart.
    const parts = isPaired
      ? [{ ...run, isMatch: true }]
      : siblingRuns(run.old, run.next, (a, b) => a.type === b.type && !a.isTextblock)
    for (const part of parts) {
      if (part.isMatch) {
        compareInPairs(part, pos, nextPos)
      } else {
        addRange(Fragment.from(part.old), Fragment.from(part.next), pos, nextPos)
      }
      pos += sizeOf(part.old)
      nextPos += sizeOf(part.next)
    }
  }

  const compareInPairs = (run: SiblingRun, pos: number, nextPos: number): void => {
    for (const [index, old] of run.old.entries()) {
      const next = run.next[index]
      if (old.type !== next.type || old.isLeaf) {
        addRange(Fragment.from(old), Fragment.from(next), pos, nextPos)
      } else {
        if (!old.sameMarkup(next)) {
          changes.attributes.push({ from: pos, to: pos + old.nodeSize, node: next })
          changes.touched.push({ from: pos, to: pos })
        }
        compareContent(old, next, pos + 1, nextPos + 1)
      }
      pos += old.nodeSize
      nextPos += next.nodeSize
    }
  }

  const addTouchedEdges = (
    run: SiblingRun,
    siblings: readonly PmNode[],
    index: number,
    pos: number
  ): void => {
    // Added or removed beside its equals, a block may as well have been on their other side.
    const isInRun = (node: PmNode | undefined): boolean =>
      !!node && [...run.old, ...run.next].some((changed) => changed.eq(node))
    let first = index
    while (isInRun(siblings[first - 1])) {
      first -= 1
      pos -= siblings[first].nodeSize
    }
    changes.touched.push({ from: pos, to: pos })
    for (let next = first; next < index + run.old.length || isInRun(siblings[next]); next += 1) {
      const isEqualBeside = next < index || next >= index + run.old.length
      const start = pos
      pos += siblings[next].nodeSize
      changes.touched.push({ from: isEqualBeside ? start : pos, to: pos })
    }
  }

  const addRange = (old: Fragment, next: Fragment, pos: number, nextPos: number): void => {
    const start = old.findDiffStart(next)
    const end = old.findDiffEnd(next)
    if (start === null || end === null) {
      return
    }
    changes.touched.push({ from: pos, to: pos + old.size })
    // Repeated text matches from both sides; the two ends must not cross.
    const overlap = Math.max(0, start - Math.min(end.a, end.b))
    changes.ranges.push({
      from: pos + start,
      to: pos + end.a + overlap,
      slice: loaded.slice(nextPos + start, nextPos + end.b + overlap)
    })
  }

  compareContent(current, loaded, 0, 0)
  return changes
}

function sizeOf(nodes: readonly PmNode[]): number {
  return Fragment.from(nodes).size
}

function siblingRuns(
  old: readonly PmNode[],
  next: readonly PmNode[],
  isMatch: (a: PmNode, b: PmNode) => boolean
): SiblingRun[] {
  const diff = diffArrays([...old], [...next], {
    comparator: isMatch,
    maxEditLength: MAX_CHANGED_SIBLINGS
  })
  if (!diff) {
    return [{ isMatch: false, old, next }]
  }
  const runs: SiblingRun[] = []
  let oldIndex = 0
  let nextIndex = 0
  for (const { added, removed, count } of diff) {
    const oldPart = added ? [] : old.slice(oldIndex, oldIndex + count)
    const nextPart = removed ? [] : next.slice(nextIndex, nextIndex + count)
    oldIndex += oldPart.length
    nextIndex += nextPart.length
    const last = runs.at(-1)
    if (last && !last.isMatch && (added || removed)) {
      runs.splice(-1, 1, {
        isMatch: false,
        old: [...last.old, ...oldPart],
        next: [...last.next, ...nextPart]
      })
    } else {
      runs.push({ isMatch: !added && !removed, old: oldPart, next: nextPart })
    }
  }
  return runs
}
