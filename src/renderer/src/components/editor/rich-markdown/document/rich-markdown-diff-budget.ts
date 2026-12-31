import type { ChangeObject } from 'diff'

/** Limits diffs by steps, not time: on a busy machine, a time limit can rewrite untouched lines. 25,000 steps take about 1 ms. */
export type DiffBudget = {
  steps: number
  /** Whether all diffs share the steps, instead of each having as many. */
  isShared: boolean
}

/** Runs a diff that takes about `edits * min(edits, shorterLength)` steps; undefined when that is over the budget. */
export function diffWithinBudget<T>(
  budget: DiffBudget,
  shorterLength: number,
  diff: (maxEditLength: number) => ChangeObject<T>[] | undefined
): ChangeObject<T>[] | undefined {
  const { steps } = budget
  const changes = diff(Math.floor(Math.max(Math.sqrt(steps), steps / Math.max(shorterLength, 1))))
  if (budget.isShared) {
    const edits = (changes ?? []).reduce(
      (total, change) => total + (change.added || change.removed ? change.count : 0),
      0
    )
    budget.steps = changes ? Math.max(0, steps - edits * Math.min(edits, shorterLength)) : 0
  }
  return changes
}
