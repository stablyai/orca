import { diffWordsWithSpace } from 'diff'
import type { editor, IPosition } from 'monaco-editor'

/** A run of old lines replaced by new ones; 0-based start, either side may be empty. */
export type LinesHunk = { oldStart: number; oldCount: number; newLines: string[] }

/** `viewState` for `oldLines` after `hunks`: carets and the first visible line stay on their text. */
export function viewStateAfterLineEdits(
  viewState: editor.ICodeEditorViewState,
  oldLines: string[],
  hunks: LinesHunk[]
): editor.ICodeEditorViewState {
  const followText = (position: IPosition, other: IPosition): IPosition => {
    const { lineNumber, column } = position
    const followed = positionAfterEdits(position, oldLines, hunks)
    if (column > 1 || lineNumber <= other.lineNumber) {
      return followed
    }
    // A selection ending at column 1 ends with the line above, so text added between stays outside.
    const above = { lineNumber: lineNumber - 1, column: oldLines[lineNumber - 2].length + 1 }
    const endAbove = positionAfterEdits(above, oldLines, hunks)
    return { lineNumber: Math.min(followed.lineNumber, endAbove.lineNumber + 1), column }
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
  hunks: LinesHunk[]
): IPosition {
  const line = lineAfterEdits(lineNumber, hunks)
  const index = lineNumber - 1
  const rewritten = textInPlaceOf(index, hunks)
  const offset =
    rewritten && column > 1 ? offsetAfterRewrite(oldLines[index], rewritten, column - 1) : undefined
  if (!rewritten || offset === undefined) {
    return { lineNumber: line, column }
  }
  const before = rewritten.slice(0, offset).split('\n')
  return { lineNumber: line + before.length - 1, column: before.at(-1)!.length + 1 }
}

/** The text that replaced this line; undefined when nothing did, or when it is unclear which part. */
function textInPlaceOf(index: number, hunks: LinesHunk[]): string | undefined {
  const hunk = hunks.find(
    ({ oldStart, oldCount }) => index >= oldStart && index < oldStart + oldCount
  )
  if (!hunk) {
    return undefined
  }
  const { oldStart, oldCount, newLines } = hunk
  // A formatter may split one line into several.
  if (oldCount === 1) {
    return newLines.join('\n')
  }
  return oldCount === newLines.length ? newLines[index - oldStart] : undefined
}

// A minified or fully rewritten line must not stall the update.
const MAX_REWRITTEN_CHARACTERS = 10_000
const MAX_CHANGED_WORDS = 100

/** The place behind the same word in `newText`; undefined when too much differs to tell. */
function offsetAfterRewrite(oldText: string, newText: string, offset: number): number | undefined {
  const changes =
    oldText.length + newText.length > MAX_REWRITTEN_CHARACTERS
      ? undefined
      : diffWordsWithSpace(oldText, newText, { maxEditLength: MAX_CHANGED_WORDS })
  let oldAt = 0
  let newAt = 0
  for (const [i, { added, removed, value }] of (changes ?? []).entries()) {
    const inside = offset - oldAt
    if (!added && inside <= value.length) {
      if (!removed) {
        return newAt + inside
      }
      const replacement = changes?.[i + 1]?.added ? changes[i + 1].value.length : 0
      return newAt + (inside === value.length ? replacement : Math.min(inside, replacement))
    }
    oldAt += added ? 0 : value.length
    newAt += removed ? 0 : value.length
  }
  return undefined
}
