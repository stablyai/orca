import type { AppState } from '@/store/types'
import { isEditDroppedOnClose } from '@/components/editor/save/flush/edits-dropped-on-close'
import {
  getWindowOwnershipSnapshot,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'
import type { OpenFile } from '../types/open-file'

type Drafts = AppState['editorDrafts'] | undefined

const shownFileIds = new Set<string>()

/** An editor here loaded the file with its unsaved text: from now on it is a draft like any other. */
export function noteUnsavedTextShown(fileId: string): void {
  shownFileIds.add(fileId)
}

/** Unsaved text a project move brought along. A starting host's list can omit its tab for a moment; drawn again, the tab must find its text. */
export function holdsMovedEdit(file: OpenFile, drafts: Drafts): boolean {
  return (
    file.fromProjectMove === true &&
    file.isDirty &&
    drafts?.[file.id] !== undefined &&
    !isEditDroppedOnClose(file.id)
  )
}

/** A tab here has shown the text, or another window may: it counts as any other draft. */
function isShownSomewhere(file: OpenFile, environmentId: string): boolean {
  const { splitByWorkspace } = getWindowOwnershipSnapshot()
  const hostId = toRuntimeExecutionHostId(environmentId)
  return (
    shownFileIds.has(file.id) ||
    Boolean(splitByWorkspace?.[workspaceIdentityForRenderer(file.worktreeId, hostId)]?.length)
  )
}

/** Moved texts of files drawn without a tab, stranded for recovery instead of dropped or hidden. */
export function strandUnshownMovedEdits(
  state: Partial<Pick<AppState, 'editorDrafts' | 'strandedEditorDrafts'>> &
    Pick<AppState, 'openFiles'>,
  isDrawnWithoutTab: (file: OpenFile) => boolean
): { fileIds: ReadonlySet<string>; patch: Partial<Pick<AppState, 'strandedEditorDrafts'>> } {
  const fileIds = new Set<string>()
  const strandedEditorDrafts = { ...state.strandedEditorDrafts }
  for (const file of state.openFiles) {
    const { filePath, relativePath, worktreeId, language, runtimeEnvironmentId } = file
    if (
      !runtimeEnvironmentId ||
      !holdsMovedEdit(file, state.editorDrafts) ||
      isShownSomewhere(file, runtimeEnvironmentId) ||
      !isDrawnWithoutTab(file)
    ) {
      continue
    }
    fileIds.add(file.id)
    const draft: PersistedOpenFile = {
      filePath,
      relativePath,
      worktreeId,
      language,
      runtimeEnvironmentId,
      fromProjectMove: true,
      dirtyDraftContent: state.editorDrafts![file.id],
      ...(file.lastKnownDiskSignature
        ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
        : {})
    }
    strandedEditorDrafts[worktreeId] = [...(strandedEditorDrafts[worktreeId] ?? []), draft]
  }
  return { fileIds, patch: fileIds.size > 0 ? { strandedEditorDrafts } : {} }
}
