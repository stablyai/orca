import {
  assertReadOnlyNotebookFits,
  isNotebookFilePath
} from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
import { keepShownCsvPreview } from '../csv/preview/csv-file-content'
import {
  keepNotebookSourceSession,
  verifyNotebookSourceSession
} from '../notebook/notebook-source-session'
import type { FileContent } from './editor-panel-content-types'

/**
 * Checks a read before its tab shows it: a read-only notebook keeps the text-file limit, and a
 * notebook's text is matched against the tab's remembered Source session. True when it matches.
 */
export async function admitRead(
  filePath: string,
  fileId: string,
  read: FileContent,
  tab: { readOnly?: boolean } | undefined,
  isCurrent: () => boolean
): Promise<boolean> {
  assertReadOnlyNotebookFits(filePath, read, tab?.readOnly)
  return (
    isNotebookFilePath(filePath) &&
    verifyNotebookSourceSession(fileId, filePath, read.content, isCurrent)
  )
}

/** A tab's content after a read, keeping what its shown copy still holds for the same text. */
export function withLoadedFileContent(
  prev: Record<string, FileContent>,
  fileId: string,
  loaded: FileContent,
  sourceSessionVerified: boolean
): Record<string, FileContent> {
  const shown = prev[fileId]
  return {
    ...prev,
    [fileId]: keepNotebookSourceSession(
      shown,
      keepShownCsvPreview(shown, loaded),
      sourceSessionVerified
    )
  }
}
