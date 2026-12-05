import {
  isNotebookFilePath,
  MAX_NOTEBOOK_FILE_SIZE,
  notebookTooLargeToSaveMessage
} from '../../../shared/editor/notebooks/notebook-file-size-limit'

/**
 * Refuses to save a notebook whose UTF-8 bytes pass the size Orca opens notebooks at, so Orca
 * never writes a notebook it would then refuse to reopen. Counted without encoding the text.
 */
export function assertNotebookSaveFits(
  filePath: string,
  content: string,
  limit = MAX_NOTEBOOK_FILE_SIZE
): void {
  if (!isNotebookFilePath(filePath)) {
    return
  }
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > limit) {
    throw new Error(notebookTooLargeToSaveMessage(bytes))
  }
}
