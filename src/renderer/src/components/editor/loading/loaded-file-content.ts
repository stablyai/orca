import { keepShownCsvPreview } from '../csv/preview/csv-file-content'
import { keepNotebookSourceSession } from '../notebook/notebook-source-session'
import type { FileContent } from './editor-panel-content-types'

/** A tab's content after a read, keeping what its shown copy still holds for the same text. */
export function withLoadedFileContent(
  prev: Record<string, FileContent>,
  fileId: string,
  loaded: FileContent
): Record<string, FileContent> {
  const shown = prev[fileId]
  return { ...prev, [fileId]: keepNotebookSourceSession(shown, keepShownCsvPreview(shown, loaded)) }
}
