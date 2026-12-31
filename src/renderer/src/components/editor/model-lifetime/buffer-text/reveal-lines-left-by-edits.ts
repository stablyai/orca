import type { editor, IRange } from 'monaco-editor'

// Monaco's public types leave out folded lines.
type FoldingEditor = {
  _getViewModel: () => { getHiddenAreas: () => IRange[] } | null
  setHiddenAreas: (ranges: IRange[]) => void
}

function canFold(value: editor.ICodeEditor): value is editor.ICodeEditor & FoldingEditor {
  return '_getViewModel' in value && 'setHiddenAreas' in value
}

/** Monaco throws while no line is visible, so a diff unfolds first when `edits` remove every line outside its folds. */
export function revealLinesLeftByEdits(
  editors: readonly editor.ICodeEditor[],
  model: editor.ITextModel,
  edits: readonly editor.IIdentifiedSingleEditOperation[]
): void {
  const removed = edits
    .filter(({ range }) => range.endLineNumber > range.startLineNumber)
    .map(({ range }) => ({ start: range.startLineNumber + 1, end: range.endLineNumber }))
  if (removed.length === 0) {
    return
  }
  for (const attachedEditor of editors) {
    if (attachedEditor.getModel() !== model || !canFold(attachedEditor)) {
      continue
    }
    const hidden = attachedEditor._getViewModel()?.getHiddenAreas() ?? []
    if (hidden.length === 0) {
      continue
    }
    const gone = [
      ...removed,
      ...hidden.map(({ startLineNumber, endLineNumber }) => ({
        start: startLineNumber,
        end: endLineNumber
      }))
    ].sort((a, b) => a.start - b.start)
    let firstLeft = 1
    for (const { start, end } of gone) {
      if (start > firstLeft) {
        break
      }
      firstLeft = Math.max(firstLeft, end + 1)
    }
    if (firstLeft > model.getLineCount()) {
      attachedEditor.setHiddenAreas([])
    }
  }
}
