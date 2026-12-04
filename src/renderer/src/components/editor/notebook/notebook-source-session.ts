import {
  isNotebookFilePath,
  MAX_NOTEBOOK_SOURCE_VIEW_CHARS
} from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
import type { FileContent } from '../loading/editor-panel-content-types'

/** Past the limit, raw notebook JSON stays out of the text editor and text plugins. */
export function isNotebookTextTooLarge(text: string | undefined): boolean {
  return (text?.length ?? 0) > MAX_NOTEBOOK_SOURCE_VIEW_CHARS
}

/** The tab's own Source session saved this text, so Source may keep showing it past the limit. */
export function hasLiveNotebookSourceSession(loaded: FileContent | undefined): boolean {
  return loaded?.sourceSessionText !== undefined && loaded.sourceSessionText === loaded.content
}

/**
 * The saving tab's content after a save. A save from a notebook tab showing Source keeps (or
 * starts) its Source session on the saved text, so a draft grown past the limit stays
 * repairable there. A save from any other view starts none.
 */
export function savedTabContent(
  shown: FileContent | undefined,
  filePath: string,
  content: string,
  storedViewIsSource: boolean
): FileContent {
  const showingSource =
    storedViewIsSource &&
    isNotebookFilePath(filePath) &&
    (!isNotebookTextTooLarge(shown?.content) || hasLiveNotebookSourceSession(shown))
  return showingSource
    ? { content, isBinary: false, sourceSessionText: content }
    : { content, isBinary: false }
}

/**
 * A read that returns the session's own text, such as a hidden tab revalidating, keeps the
 * session. Any other read, such as a fresh open, a retry or external growth, ends it.
 */
export function keepNotebookSourceSession(
  shown: FileContent | undefined,
  loaded: FileContent
): FileContent {
  return shown && hasLiveNotebookSourceSession(shown) && loaded.content === shown.content
    ? { ...loaded, content: shown.content, sourceSessionText: shown.content }
    : loaded
}
