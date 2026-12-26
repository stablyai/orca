import { ownRetainedString } from '../../../../../shared/text/own-retained-string'

export type CsvHistoryDirection = 'undo' | 'redo'
type CsvEditStep<View> = { at: number; removed: string; inserted: string; view: View }
export type CsvEditHistory<View> = {
  /** The text the last step left. Steps never apply to any other text. */
  text: string
  undo: readonly CsvEditStep<View>[]
  redo: readonly CsvEditStep<View>[]
}

// Editable tables stay under 1 MiB, so even whole-file edits keep a few steps.
const MAX_HISTORY_CHARACTERS = 8 * 1024 * 1024

export function recordCsvEdit<View>(
  history: CsvEditHistory<View> | undefined,
  before: string,
  after: string,
  view: View
): CsvEditHistory<View> | undefined {
  if (before === after) {
    return history
  }
  const shorter = Math.min(before.length, after.length)
  let at = 0
  while (at < shorter && before.charCodeAt(at) === after.charCodeAt(at)) {
    at += 1
  }
  let tail = 0
  while (
    tail < shorter - at &&
    before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
  ) {
    tail += 1
  }
  const steps = [
    ...(history?.text === before ? history.undo : []),
    {
      at,
      removed: ownRetainedString(before.slice(at, before.length - tail)),
      inserted: ownRetainedString(after.slice(at, after.length - tail)),
      view
    }
  ]
  let kept = 0
  let first = steps.length
  for (const step of steps.toReversed()) {
    kept += step.removed.length + step.inserted.length
    if (kept > MAX_HISTORY_CHARACTERS) {
      break
    }
    first -= 1
  }
  return { text: after, undo: steps.slice(first), redo: [] }
}

/** Null when there is no step, or when the text changed elsewhere since the last one. */
export function travelCsvEditHistory<View>(
  history: CsvEditHistory<View> | undefined,
  text: string,
  direction: CsvHistoryDirection
): { history: CsvEditHistory<View>; view: View } | null {
  const step = history?.[direction].at(-1)
  if (!history || !step || history.text !== text) {
    return null
  }
  const undoing = direction === 'undo'
  const present = undoing ? step.inserted : step.removed
  const replacement = undoing ? step.removed : step.inserted
  return {
    history: {
      text: text.slice(0, step.at) + replacement + text.slice(step.at + present.length),
      undo: undoing ? history.undo.slice(0, -1) : [...history.undo, step],
      redo: undoing ? [...history.redo, step] : history.redo.slice(0, -1)
    },
    view: step.view
  }
}
