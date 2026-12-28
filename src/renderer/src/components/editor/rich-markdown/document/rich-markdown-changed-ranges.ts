import { createDocument, type Editor } from '@tiptap/core'
import { Fragment, Slice, type Node as PmNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { ReplaceAroundStep, ReplaceStep } from '@tiptap/pm/transform'
import { diffArrays } from 'diff'
import { fillEmptyListItems } from '../schema/rich-markdown-normalize'
import { getRichMarkdownSerializationDocument } from '../schema/rich-markdown-trailing-paragraph'

/** What differs, in document order and in positions of the old document. */
type DocumentChanges = {
  ranges: { from: number; to: number; slice: Slice }[]
  /** Nodes whose content stays or is in `ranges`; `node` has the new attributes. */
  attributes: { from: number; to: number; node: PmNode }[]
}

/** Neighbouring siblings that all match one by one, or none does. */
type SiblingRun = { isMatch: boolean; old: readonly PmNode[]; next: readonly PmNode[] }

// Past this many, everything from the first to the last changed sibling counts as one range.
const MAX_CHANGED_SIBLINGS = 100

/**
 * Loads `markdown` by replacing only what differs, so undo steps and nodes elsewhere survive.
 * Returns where a position in the old document is in the new one.
 */
export function replaceChangedRichMarkdown(
  editor: Editor,
  markdown: string
): (position: number) => number {
  const { state } = editor.view
  const { doc } = state
  const loaded = loadedDocument(editor, state, markdown)
  const scaffold =
    getRichMarkdownSerializationDocument(editor).childCount < doc.childCount ? doc.lastChild : null
  // The empty paragraph shown below a final block is in no file, so it is not a difference.
  const current = scaffold ? doc.cut(0, doc.content.size - scaffold.nodeSize) : doc
  const changes = documentChanges(current, loaded)
  let target = loaded
  if (scaffold && loaded.lastChild?.type !== scaffold.type) {
    target = loaded.copy(loaded.content.addToEnd(scaffold))
  } else if (scaffold) {
    changes.ranges.push({ from: current.content.size, to: doc.content.size, slice: Slice.empty })
  }
  // Exclude other views’ edits/reloads from this view’s undo so it cannot revert or resurrect their text.
  editor.view.dispatch(
    changesTransaction(state, target, changes)
      .setMeta('addToHistory', false)
      .setMeta('preventUpdate', true)
      .setMeta('preventAutolink', true)
  )
  return (position) => positionAfterChanges(position, changes)
}

/** The document that `setContent` makes of `markdown`, with lists repaired as on the first load. */
function loadedDocument(editor: Editor, state: EditorState, markdown: string): PmNode {
  const parsed = createDocument(editor.markdown!.parse(markdown), editor.schema)
  return fillEmptyListItems(state.tr.replaceWith(0, state.doc.content.size, parsed).doc)
}

function changesTransaction(
  state: EditorState,
  target: PmNode,
  { ranges, attributes }: DocumentChanges
): Transaction {
  const { tr } = state
  for (const { from, to, node } of attributes) {
    const wrapper = new Slice(Fragment.from(node.copy()), 0, 0)
    tr.maybeStep(new ReplaceAroundStep(from, to, from + 1, to - 1, wrapper, 1, true))
  }
  for (const { from, to, slice } of ranges.toReversed()) {
    tr.maybeStep(new ReplaceStep(from, to, slice))
  }
  return tr.doc.eq(target) ? tr : state.tr.replaceWith(0, state.doc.content.size, target.content)
}

function positionAfterChanges(position: number, { ranges }: DocumentChanges): number {
  let shift = 0
  for (const { from, to, slice } of ranges) {
    if (position <= from) {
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
  const changes: DocumentChanges = { ranges: [], attributes: [] }

  const compareContent = (old: PmNode, next: PmNode, pos: number, nextPos: number): void => {
    if (old.inlineContent) {
      addRange(old.content, next.content, pos, nextPos)
      return
    }
    for (const run of siblingRuns(old.children, next.children, (a, b) => a.eq(b))) {
      if (!run.isMatch) {
        compareRun(run, pos, nextPos)
      }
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
        }
        compareContent(old, next, pos + 1, nextPos + 1)
      }
      pos += old.nodeSize
      nextPos += next.nodeSize
    }
  }

  const addRange = (old: Fragment, next: Fragment, pos: number, nextPos: number): void => {
    const start = old.findDiffStart(next)
    const end = old.findDiffEnd(next)
    if (start === null || end === null) {
      return
    }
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
