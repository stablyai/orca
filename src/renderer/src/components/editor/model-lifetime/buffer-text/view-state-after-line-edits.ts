import { diffWordsWithSpace, type ChangeObject } from 'diff'
import type { editor, IPosition } from 'monaco-editor'

/** A run of old lines replaced by new ones; 0-based start, either side may be empty. */
export type LinesHunk = { oldStart: number; oldCount: number; newLines: string[] }

type RewrittenLine = { text: string; changes: ChangeObject<string>[] }
/** Per old line number, so many carets in one line share one diff. */
type RewrittenLines = Map<number, RewrittenLine | undefined>

/** `viewState` for `oldLines` after `hunks`: carets and the first visible line stay on their text. */
export function viewStateAfterLineEdits(
  viewState: editor.ICodeEditorViewState,
  oldLines: string[],
  hunks: LinesHunk[]
): editor.ICodeEditorViewState {
  const rewrittenLines: RewrittenLines = new Map()
  const followsWords = viewState.cursorState.length <= MAX_CARETS_FOLLOWING_WORDS
  const afterEdits = (position: IPosition): IPosition =>
    followsWords
      ? positionAfterEdits(position, oldLines, hunks, rewrittenLines)
      : { lineNumber: lineAfterEdits(position.lineNumber, hunks), column: position.column }
  const followText = (position: IPosition, other: IPosition): IPosition => {
    const { lineNumber, column } = position
    const followed = afterEdits(position)
    if (column > 1 || lineNumber <= other.lineNumber) {
      return followed
    }
    // A selection ending at column 1 ends with the line above, so text added between stays outside.
    const endOfLineAbove = {
      lineNumber: lineNumber - 1,
      // A hidden tab's saved selection can lie past the end of the text.
      column: (oldLines.at(lineNumber - 2)?.length ?? 0) + 1
    }
    const above = afterEdits(endOfLineAbove)
    return { lineNumber: Math.min(followed.lineNumber, above.lineNumber + 1), column }
  }
  const { firstPosition, firstPositionDeltaTop } = viewState.viewState
  // As browsers do, a view scrolled to the very top stays there and shows lines added above.
  const atTop =
    firstPosition.lineNumber === 1 && firstPosition.column === 1 && firstPositionDeltaTop >= 0
  return {
    ...viewState,
    cursorState: viewState.cursorState.map((cursor) => ({
      ...cursor,
      selectionStart: followText(cursor.selectionStart, cursor.position),
      position: followText(cursor.position, cursor.selectionStart)
    })),
    viewState: {
      ...viewState.viewState,
      firstPosition: atTop
        ? firstPosition
        : { ...firstPosition, lineNumber: lineAfterEdits(firstPosition.lineNumber, hunks) }
    }
  }
}

/** The line's new number. A rewritten line keeps its place in the text that replaced it. */
function lineAfterEdits(line: number, hunks: LinesHunk[]): number {
  let shift = 0
  for (const { oldStart, oldCount, newLines } of hunks) {
    const offset = line - 1 - oldStart
    if (offset < 0) {
      break
    }
    if (offset < oldCount) {
      return oldStart + shift + Math.min(offset, Math.max(newLines.length - 1, 0)) + 1
    }
    shift += newLines.length - oldCount
  }
  return line + shift
}

/** A caret in a rewritten line stays after the same word, so a formatted save does not move typing. */
function positionAfterEdits(
  { lineNumber, column }: IPosition,
  oldLines: string[],
  hunks: LinesHunk[],
  rewrittenLines: RewrittenLines
): IPosition {
  const kept = { lineNumber: lineAfterEdits(lineNumber, hunks), column }
  if (column === 1) {
    return kept
  }
  if (!rewrittenLines.has(lineNumber)) {
    rewrittenLines.set(lineNumber, rewrittenLine(lineNumber - 1, oldLines, hunks))
  }
  const rewritten = rewrittenLines.get(lineNumber)
  if (!rewritten) {
    return kept
  }
  const offset = offsetAfterChanges(rewritten.changes, column - 1)
  if (offset === undefined) {
    return kept
  }
  const before = rewritten.text.slice(0, offset).split('\n')
  return { lineNumber: kept.lineNumber + before.length - 1, column: before.at(-1)!.length + 1 }
}

/** What replaced this line; undefined when nothing did, or when it is unclear which part. */
function rewrittenLine(
  index: number,
  oldLines: string[],
  hunks: LinesHunk[]
): RewrittenLine | undefined {
  const hunk = hunks.find(
    ({ oldStart, oldCount }) => index >= oldStart && index < oldStart + oldCount
  )
  if (!hunk || (hunk.oldCount !== 1 && hunk.oldCount !== hunk.newLines.length)) {
    return undefined
  }
  const oldText = oldLines[index]
  const split = hunk.newLines.join('\n')
  // One line became several: split by a formatter if the words are the same, else lines were added.
  const text =
    hunk.oldCount === 1 &&
    oldText.length + split.length <= MAX_REWRITTEN_CHARACTERS &&
    wordsOf(oldText) === wordsOf(split)
      ? split
      : hunk.newLines[index - hunk.oldStart]
  return text ? { text, changes: wordChanges(oldText, text) } : undefined
}

function wordsOf(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, '')
}

// Each caret may need its own diff; a minified or fully rewritten line must not stall the update.
const MAX_CARETS_FOLLOWING_WORDS = 15
const MAX_REWRITTEN_CHARACTERS = 10_000
const MAX_CHANGED_WORDS = 100

/** Empty when too much differs to tell. */
function wordChanges(oldText: string, newText: string): ChangeObject<string>[] {
  return oldText.length + newText.length > MAX_REWRITTEN_CHARACTERS
    ? []
    : (diffWordsWithSpace(oldText, newText, { maxEditLength: MAX_CHANGED_WORDS }) ?? [])
}

/** The place behind the same word in the new text; undefined without a diff. */
function offsetAfterChanges(changes: ChangeObject<string>[], offset: number): number | undefined {
  let oldAt = 0
  let newAt = 0
  for (const [i, { added, removed, value }] of changes.entries()) {
    const inside = offset - oldAt
    if (!added && inside <= value.length) {
      if (!removed) {
        return newAt + inside
      }
      const replacement = changes[i + 1]?.added ? changes[i + 1].value.split('\n', 1)[0].length : 0
      return newAt + (inside === value.length ? replacement : Math.min(inside, replacement))
    }
    oldAt += added ? 0 : value.length
    newAt += removed ? 0 : value.length
  }
  return undefined
}
