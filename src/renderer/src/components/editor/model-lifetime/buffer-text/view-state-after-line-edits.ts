import type { editor, IPosition } from 'monaco-editor'

/** A run of old lines replaced by new ones; 0-based start, either side may be empty. */
export type LinesHunk = { oldStart: number; oldCount: number; newLines: string[] }

/** `viewState` for the text after `hunks`: carets and the first visible line stay on their text. */
export function viewStateAfterLineEdits(
  viewState: editor.ICodeEditorViewState,
  oldLines: string[],
  hunks: LinesHunk[]
): editor.ICodeEditorViewState {
  const followText = ({ lineNumber, column }: IPosition): IPosition => ({
    lineNumber: lineAfterEdits(lineNumber, hunks, oldLines[lineNumber - 1]),
    column
  })
  const { firstPosition, firstPositionDeltaTop } = viewState.viewState
  // As browsers do, a view scrolled to the very top stays there and shows lines added above.
  const atTop =
    firstPosition.lineNumber === 1 && firstPosition.column === 1 && firstPositionDeltaTop >= 0
  return {
    ...viewState,
    cursorState: viewState.cursorState.map((cursor) => ({
      ...cursor,
      selectionStart: followText(cursor.selectionStart),
      position: followText(cursor.position)
    })),
    viewState: {
      ...viewState.viewState,
      firstPosition: atTop
        ? firstPosition
        : { ...firstPosition, lineNumber: lineAfterEdits(firstPosition.lineNumber, hunks) }
    }
  }
}

/** The line's new number. A rewritten line keeps its place unless `movedText` is found elsewhere. */
function lineAfterEdits(line: number, hunks: LinesHunk[], movedText?: string): number {
  let shift = 0
  for (const { oldStart, oldCount, newLines } of hunks) {
    const offset = line - 1 - oldStart
    if (offset < 0) {
      break
    }
    if (offset < oldCount) {
      const samePlace = oldStart + shift + Math.min(offset, Math.max(newLines.length - 1, 0)) + 1
      return (movedText ? onlyAddedLine(movedText, hunks) : null) ?? samePlace
    }
    shift += newLines.length - oldCount
  }
  return line + shift
}

/** The new number of the one added line that reads `text`; null for none or several, like `}`. */
function onlyAddedLine(text: string, hunks: LinesHunk[]): number | null {
  let found: number | null = null
  let shift = 0
  for (const { oldStart, oldCount, newLines } of hunks) {
    const index = newLines.indexOf(text)
    if (index !== -1) {
      if (found !== null || newLines.includes(text, index + 1)) {
        return null
      }
      found = oldStart + shift + index + 1
    }
    shift += newLines.length - oldCount
  }
  return found
}
