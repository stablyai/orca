import type { AppState } from '@/store/types'
import { unsavedTextOfTab } from '@/runtime/workspace-layout/server/held-draft-entries'
import { isEditDroppedOnClose } from '@/store/slices/editor/closing/edits-dropped-on-close'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { OpenFile } from '../types/open-file'

type Drafts = AppState['editorDrafts'] | undefined

const shownFileIds = new Set<string>()

/** An editor here loaded the file with its unsaved text: from now on it is a draft like any other. */
export function noteUnsavedTextShown(fileId: string): void {
  shownFileIds.add(fileId)
}

/** Unsaved text typed or kept here; a dirty flag without a draft is only the host's. */
export function holdsUnsavedEdit(file: OpenFile, drafts: Drafts): boolean {
  return file.isDirty && drafts?.[file.id] !== undefined && !isEditDroppedOnClose(file.id)
}

/** Unsaved text a project move brought along. A starting host's list can omit its tab for a moment; drawn again, the tab must find its text. */
export function holdsMovedEdit(file: OpenFile, drafts: Drafts): boolean {
  return file.fromProjectMove === true && holdsUnsavedEdit(file, drafts)
}

/** Only an unseen move can need recovery when its tab is missing. */
export function unseenMovedText(file: OpenFile, drafts: Drafts): string | undefined {
  return file.runtimeEnvironmentId && holdsMovedEdit(file, drafts) && !shownFileIds.has(file.id)
    ? drafts?.[file.id]
    : undefined
}

/** What a file loses when another client closes its tab; an emptied file is not worth a copy. */
export function textOfClosedTab(
  { editorDrafts }: { editorDrafts?: AppState['editorDrafts'] },
  file: OpenFile
): string | undefined {
  return editorDrafts ? unsavedTextOfTab({ editorDrafts }, file) || undefined : undefined
}

/** Texts whose tab another client closed, and which no other window showed. */
const onlyInThisWindow = new WeakSet<object>()

export function isOnlyInThisWindow(draft: object): boolean {
  return onlyInThisWindow.has(draft)
}

export function draftToRecover(
  file: OpenFile,
  content: string,
  isOnlyCopy: boolean
): PersistedOpenFile {
  const draft = movedDraft(file, content)
  if (isOnlyCopy) {
    onlyInThisWindow.add(draft)
  }
  return draft
}

export function movedDraft(file: OpenFile, content: string): PersistedOpenFile {
  return {
    filePath: file.filePath,
    relativePath: file.relativePath,
    worktreeId: file.worktreeId,
    language: file.language,
    runtimeEnvironmentId: file.runtimeEnvironmentId,
    fromProjectMove: true,
    dirtyDraftContent: content,
    ...(file.lastKnownDiskSignature ? { lastKnownDiskSignature: file.lastKnownDiskSignature } : {})
  }
}
