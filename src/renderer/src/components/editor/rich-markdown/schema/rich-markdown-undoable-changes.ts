import { Extension } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { AddMarkStep, AttrStep, RemoveMarkStep, StepMap, type Step } from '@tiptap/pm/transform'

export type DocumentRange = { from: number; to: number }

// Every edit maps all of these; past this many, one range stands for them all.
const MAX_CHANGES = 500

const undoableChanges = new PluginKey<readonly DocumentRange[]>('richMarkdownUndoableChanges')

/** Tracks where undo or redo in this view can change the document. */
export const RichMarkdownUndoableChanges = Extension.create({
  name: 'richMarkdownUndoableChanges',
  addProseMirrorPlugins() {
    return [
      new Plugin<readonly DocumentRange[]>({
        key: undoableChanges,
        state: {
          init: () => [],
          apply: (transaction, changes) => {
            const isUndoable = isInHistory(transaction)
            return transaction.steps.reduce(
              (mapped, step, index) =>
                isUndoable
                  ? withChangesOf(step, mapped, {
                      before: transaction.docs[index],
                      after: transaction.docs[index + 1] ?? transaction.doc
                    })
                  : withoutReplaced(step.getMap(), mapped),
              changes
            )
          }
        }
      })
    ]
  }
})

export function getUndoableChanges(state: EditorState): readonly DocumentRange[] {
  return undoableChanges.getState(state) ?? []
}

function isInHistory(transaction: Transaction): boolean {
  const root: Transaction | undefined = transaction.getMeta('appendedTransaction')
  return transaction.getMeta('addToHistory') !== false && root?.getMeta('addToHistory') !== false
}

// Text typed at an earlier change joins its range: once that is undone, both are one position again.
function withChangesOf(
  step: Step,
  changes: readonly DocumentRange[],
  { before, after }: { before: PmNode; after: PmNode }
): DocumentRange[] {
  const map = step.getMap()
  let ranges = changes.map(({ from, to }) => ({ from: map.map(from, -1), to: map.map(to, 1) }))
  const add = ({ from, to }: DocumentRange): void => {
    const isBeside = (range: DocumentRange): boolean => range.from <= to && range.to >= from
    const joined = ranges.filter(isBeside)
    ranges = ranges.filter((range) => !isBeside(range))
    ranges.push(enclosingRange([...joined, { from, to }]))
  }
  if (map === StepMap.empty) {
    add(markupRange(step, after))
  }
  map.forEach((oldFrom, oldTo, newFrom, newTo) => {
    const start = before.resolve(oldFrom)
    const removesBlockEdge = oldTo > (start.parent.inlineContent ? start.end() : oldFrom)
    const changed = { from: newFrom, to: newTo }
    add(removesBlockEdge ? withNearestTexts(after, changed) : changed)
  })
  return ranges.length > MAX_CHANGES ? [enclosingRange(ranges)] : ranges
}

// Marks and attributes move nothing, so the step map does not say where they changed.
function markupRange(step: Step, doc: PmNode): DocumentRange {
  if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
    return { from: step.from, to: step.to }
  }
  return step instanceof AttrStep
    ? { from: step.pos, to: step.pos + 1 }
    : { from: 0, to: doc.content.size }
}

// A file cannot tell a deleted block from the end of the text before it, joined with the next one.
function withNearestTexts(doc: PmNode, { from, to }: DocumentRange): DocumentRange {
  const start = doc.resolve(from)
  const end = doc.resolve(to)
  from = start.parent.inlineContent ? start.start() : from
  to = end.parent.inlineContent ? end.end() : to
  while (from > 0 && !isBesideInline(doc, from, 'nodeBefore')) {
    from -= 1
  }
  while (to < doc.content.size && !isBesideInline(doc, to, 'nodeAfter')) {
    to += 1
  }
  return { from, to }
}

function isBesideInline(doc: PmNode, position: number, side: 'nodeBefore' | 'nodeAfter'): boolean {
  return !!doc.resolve(position)[side]?.isInline
}

// The history drops a step in the same case: when its whole surroundings are replaced.
function withoutReplaced(map: StepMap, changes: readonly DocumentRange[]): DocumentRange[] {
  return changes.flatMap(({ from, to }) => {
    const start = map.mapResult(from, -1)
    const end = map.mapResult(to, 1)
    return start.deletedAcross && end.deletedAcross ? [] : [{ from: start.pos, to: end.pos }]
  })
}

function enclosingRange(ranges: readonly DocumentRange[]): DocumentRange {
  return {
    from: Math.min(...ranges.map(({ from }) => from)),
    to: Math.max(...ranges.map(({ to }) => to))
  }
}
