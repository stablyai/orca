import { joinGitFilePath } from '@/lib/path'
import { useAppStore } from '@/store'
import { getOwnerChangedMessage } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import {
  acquireEditorFileOperation,
  isSameEditorFileOperationIdentity
} from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

export function acquireCombinedDiffSectionOperation(file: OpenFile, sectionPath: string) {
  const operation = acquireEditorFileOperation(useAppStore.getState, file, {
    filePath: joinGitFilePath(file.filePath, sectionPath),
    worktreePath: file.filePath
  })
  return { ...operation, context: { ...operation.context, worktreePath: file.filePath } }
}

/** A per-save operation against the loaded owner; reopened tabs must still match route, pairing, SSH and child repo. */
export function combinedDiffSectionSaveOperation(
  file: OpenFile,
  sectionPath: string,
  loaded: ReturnType<typeof acquireEditorFileOperation>
) {
  const sameProvenance = loaded.file.operationProvenance === file.operationProvenance
  const base = loaded.forkForSave(sameProvenance)
  if (sameProvenance) {
    return { ...base, context: { ...base.context, worktreePath: file.filePath } }
  }
  const reopened = acquireCombinedDiffSectionOperation(file, sectionPath)
  if (
    reopened.file.pendingOwnerMigration ||
    reopened.file.readOnly ||
    reopened.file.csvPreviewOnly ||
    !isSameEditorFileOperationIdentity(
      { ...loaded.file, operationProvenance: undefined },
      reopened.file
    ) ||
    JSON.stringify(base.provenance) !== JSON.stringify(reopened.provenance)
  ) {
    throw new Error(getOwnerChangedMessage())
  }
  return reopened
}
