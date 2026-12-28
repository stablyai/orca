import type { editor, IPosition } from 'monaco-editor'

/** A run of old lines replaced by new ones; 0-based start, either side may be empty. */
export type LinesHunk = { oldStart: number; oldCount: number; newLines: string[] }

/** `viewState` for the text after `hunks`: carets and the first visible line stay on their text. */
export function viewStateAfterLineEdits(
  viewState: editor.ICodeEditorViewState,
  hunks: LinesHunk[]
): editor.ICodeEditorViewState {
  const followText = (position: IPosition, other: IPosition): IPosition => {
    const { lineNumber, column } = position
    const line = lineAfterEdits(lineNumber, hunks)
    // A selection ending at column 1 ends with the line above, so text added between stays outside.
    const endsWithLineAbove = column === 1 && lineNumber > other.lineNumber
    return {
      lineNumber: endsWithLineAbove
        ? Math.min(line, lineAfterEdits(lineNumber - 1, hunks) + 1)
        : line,
      column
    }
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
