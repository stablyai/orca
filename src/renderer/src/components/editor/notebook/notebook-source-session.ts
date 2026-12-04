import { useAppStore } from '@/store/index'
import {
  isNotebookFilePath,
  MAX_NOTEBOOK_SOURCE_VIEW_CHARS
} from '../../../../../shared/editor/notebooks/notebook-file-size-limit'
import { utf8ByteSizeCanDecodeToLength } from '../../../../../shared/file-write/disk-baseline-signature'
import type { NotebookSourceSession } from '@/store/slices/editor/presentation/editor-view-state'
import type { FileContent } from '../loading/editor-panel-content-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

/** Past the limit, raw notebook JSON stays out of the text editor and text plugins. */
export function isNotebookTextTooLarge(text: string | undefined): boolean {
  return (text?.length ?? 0) > MAX_NOTEBOOK_SOURCE_VIEW_CHARS
}

/** The tab's own Source session saved this text, so Source may keep showing it past the limit. */
export function hasLiveNotebookSourceSession(loaded: FileContent | undefined): boolean {
  return loaded?.sourceSessionText !== undefined && loaded.sourceSessionText === loaded.content
}

/** Whether a notebook tab is showing its raw JSON in Source, so a save from it continues the session. */
export function isShowingNotebookSource(
  shown: FileContent | undefined,
  filePath: string,
  storedViewIsSource: boolean
): boolean {
  return (
    storedViewIsSource &&
    isNotebookFilePath(filePath) &&
    (!isNotebookTextTooLarge(shown?.content) || hasLiveNotebookSourceSession(shown))
  )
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
  return isShowingNotebookSource(shown, filePath, storedViewIsSource)
    ? { content, isBinary: false, sourceSessionText: content }
    : { content, isBinary: false }
}

/**
 * A read whose text the session holds, whether this panel still shows it or the store's digest
 * matches it after the panel was unmounted, keeps the session. Any other read ends it.
 */
export function keepNotebookSourceSession(
  shown: FileContent | undefined,
  loaded: FileContent,
  sessionVerified: boolean
): FileContent {
  if (sessionVerified) {
    return { ...loaded, sourceSessionText: loaded.content }
  }
  return shown && hasLiveNotebookSourceSession(shown) && loaded.content === shown.content
    ? { ...loaded, content: shown.content, sourceSessionText: shown.content }
    : loaded
}

/**
 * SHA-256 of the text's UTF-8 bytes, with their length. A match means the same text: finding a
 * different text with the same SHA-256 is computationally infeasible, accidentally or on purpose.
 */
async function notebookTextIdentity(
  text: string
): Promise<Pick<NotebookSourceSession, 'sha256' | 'utf8Bytes'>> {
  const bytes = new TextEncoder().encode(text)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  let sha256 = ''
  for (const byte of digest) {
    sha256 += byte.toString(16).padStart(2, '0')
  }
  return { sha256, utf8Bytes: bytes.byteLength }
}

// Why: a slower hash of an older save must not overwrite the identity of a newer one.
const rememberGenerations = new Map<string, number>()

/**
 * After a save, remembers the session in the store by the saved text's identity, so it outlives
 * the editor panel (terminal selection and hidden-editor parking unmount it). A save made
 * outside Source ends it.
 */
export function recordNotebookSourceSessionSave(
  fileId: string,
  filePath: string,
  text: string,
  showingSource: boolean
): void {
  if (!isNotebookFilePath(filePath)) {
    return
  }
  const generation = (rememberGenerations.get(fileId) ?? 0) + 1
  rememberGenerations.set(fileId, generation)
  if (!showingSource) {
    useAppStore.getState().setNotebookSourceSession(fileId, null)
    return
  }
  void notebookTextIdentity(text).then((identity) => {
    const state = useAppStore.getState()
    // A newer save, leaving Source or closing the tab while hashing wins.
    if (
      rememberGenerations.get(fileId) !== generation ||
      state.markdownViewMode[fileId] !== 'source' ||
      !state.openFiles.some((file) => file.id === fileId)
    ) {
      return
    }
    state.setNotebookSourceSession(fileId, { filePath, ...identity })
  })
}

/**
 * Whether text read for a tab is the text its Source session saved. Different text, or another
 * file at this tab, ends the session; checked on every read, so a remembered session is never stale.
 */
export async function verifyNotebookSourceSession(
  fileId: string,
  filePath: string,
  text: string,
  isCurrent: () => boolean = () => true
): Promise<boolean> {
  const session = useAppStore.getState().notebookSourceSessions[fileId]
  if (!session) {
    return false
  }
  const same =
    session.filePath === filePath &&
    utf8ByteSizeCanDecodeToLength(session.utf8Bytes, text.length) &&
    (await notebookTextIdentity(text).then(
      (identity) => identity.sha256 === session.sha256 && identity.utf8Bytes === session.utf8Bytes
    ))
  const state = useAppStore.getState()
  // A save that replaced the session while hashing, or a newer read, decides instead.
  if (state.notebookSourceSessions[fileId] !== session || !isCurrent()) {
    return false
  }
  if (!same) {
    state.setNotebookSourceSession(fileId, null)
  }
  return same
}

/**
 * A tab's save: remembers or ends its notebook Source session, and returns how to update the
 * tab's content. `shownNow` is what the panel showed when the save landed.
 */
export function tabContentAfterSave(
  file: Pick<OpenFile, 'id' | 'filePath'>,
  content: string,
  shownNow: FileContent | undefined
): (shown: FileContent | undefined) => FileContent {
  const storedViewIsSource = useAppStore.getState().markdownViewMode[file.id] === 'source'
  recordNotebookSourceSessionSave(
    file.id,
    file.filePath,
    content,
    isShowingNotebookSource(shownNow, file.filePath, storedViewIsSource)
  )
  return (shown) => savedTabContent(shown, file.filePath, content, storedViewIsSource)
}

/** Another view of the file saved: unless it saved this tab's session text, the session ends. */
export function endNotebookSourceSessionUnlessSaved(
  file: Pick<OpenFile, 'id' | 'filePath'> | undefined,
  savedContent: unknown
): void {
  if (file && typeof savedContent === 'string' && isNotebookFilePath(file.filePath)) {
    void verifyNotebookSourceSession(file.id, file.filePath, savedContent)
  }
}
