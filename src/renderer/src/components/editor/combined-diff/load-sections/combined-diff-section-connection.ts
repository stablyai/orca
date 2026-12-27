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

/** A reopened tab has a new owner object. The original route, generations and child repo must still match. */
export function combinedDiffSectionSaveOperation(
  file: OpenFile,
  sectionPath: string,
  loaded: ReturnType<typeof acquireEditorFileOperation>
) {
  if (loaded.file.operationProvenance === file.operationProvenance) {
    return loaded
  }
  loaded.assertAuthorityCurrent()
  const reopened = acquireCombinedDiffSectionOperation(file, sectionPath)
  if (
    reopened.file.pendingOwnerMigration ||
    reopened.file.readOnly ||
    reopened.file.csvPreviewOnly ||
    !isSameEditorFileOperationIdentity(
      { ...loaded.file, operationProvenance: undefined },
      reopened.file
    ) ||
    JSON.stringify(loaded.provenance) !== JSON.stringify(reopened.provenance)
  ) {
    throw new Error(getOwnerChangedMessage())
  }
  return reopened
}
