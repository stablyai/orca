import type { IRange } from 'monaco-editor'
import { getSelectionEndLine } from '../../../diff-comments/diff-comment-line-range'

const FALLBACK_LINE_HEIGHT_PX = 19
export const MONACO_REVIEW_NOTES_AVAILABLE = 'orcaReviewNotesAvailable'

export type MonacoMarkdownSelectionAnnotationTarget = {
  lineNumber: number
  startLine?: number
  selectedText: string
  top: number
  left?: number
}

type MonacoMarkdownSelectionModel = {
  getLineCount: () => number
  getLineContent: (lineNumber: number) => string
  getValueInRange: (range: IRange) => string
}

type MonacoMarkdownSelectionEditor = {
  getModel: () => MonacoMarkdownSelectionModel | null
  getScrollTop: () => number
  getTopForLineNumber: (lineNumber: number) => number
}

function isEmptySelection(selection: IRange): boolean {
  return (
    selection.startLineNumber === selection.endLineNumber &&
    selection.startColumn === selection.endColumn
  )
}

export function getMonacoMarkdownSelectionAnnotationTarget(
  editorInstance: MonacoMarkdownSelectionEditor,
  selection: IRange | null,
  left?: number,
  includeCaret = false
): MonacoMarkdownSelectionAnnotationTarget | null {
  if (!selection) {
    return null
  }
  const isCaret = isEmptySelection(selection)
  if (isCaret && !includeCaret) {
    return null
  }
  const model = editorInstance.getModel()
  if (!model) {
    return null
  }
  const textEndLine = getSelectionEndLine(selection)
  const startLine = Math.min(selection.startLineNumber, textEndLine)
  const lineNumber = Math.max(selection.startLineNumber, textEndLine)
  if (startLine < 1 || lineNumber > model.getLineCount()) {
    return null
  }
  const selectedText = (
    isCaret ? model.getLineContent(lineNumber) : model.getValueInRange(selection)
  ).trim()
  if (!selectedText && !isCaret) {
    return null
  }
  const top =
    editorInstance.getTopForLineNumber(lineNumber) -
    editorInstance.getScrollTop() +
    FALLBACK_LINE_HEIGHT_PX
  return {
    lineNumber,
    startLine: startLine === lineNumber ? undefined : startLine,
    selectedText,
    top,
    left
  }
}
