import { getChangedRanges } from '@tiptap/core'
import type { Transaction } from '@tiptap/pm/state'
import { ReplaceAroundStep, ReplaceStep, type Step, type Transform } from '@tiptap/pm/transform'

// Pasting Markdown adds about three steps per bold, code or link, and getChangedRanges is quadratic in steps.
const BULK_EDIT_STEPS = 100

type ChangedRange = ReturnType<typeof getChangedRanges>[number]

/** `getChangedRanges`, or the one range around every change when there are too many steps to compare. */
export function getChangedRangesOrBounds(transform: Transform): ChangedRange[] {
  return transform.steps.length > BULK_EDIT_STEPS
    ? changedBounds(transform)
    : getChangedRanges(transform)
}

function changedBounds({ mapping, steps }: Transform): ChangedRange[] {
  let from = Infinity
  let to = -1
  mapping.maps.forEach((map, index) => {
    if (to >= 0) {
      from = map.map(from, -1)
      to = map.map(to, 1)
    }
    let resized = false
    map.forEach((_oldFrom, _oldTo, newFrom, newTo) => {
      resized = true
      from = Math.min(from, newFrom)
      to = Math.max(to, newTo)
    })
    const step: Step & { from?: number; to?: number } = steps[index]
    if (!resized && step.from !== undefined && step.to !== undefined) {
      from = Math.min(from, step.from)
      to = Math.max(to, step.to)
    }
  })
  if (to < 0) {
    return []
  }
  const inverted = mapping.invert()
  return [
    { oldRange: { from: inverted.map(from, -1), to: inverted.map(to, 1) }, newRange: { from, to } }
  ]
}

/** Whether these only format text already in the document, in bulk, as paste rules do after a paste. */
export function isBulkFormattingFollowUp(transactions: readonly Transaction[]): boolean {
  return (
    transactions.some(({ steps }) => steps.length > BULK_EDIT_STEPS) &&
    transactions.every(
      (transaction) =>
        transaction.getMeta('appendedTransaction') &&
        !transaction.steps.some(
          (step) =>
            (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) &&
            step.slice.size > 0
        )
    )
  )
}
