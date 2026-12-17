import { isDeferredUntitledFile } from '@/lib/editor/file-operations/deferred-untitled-file'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { mayShareEditorBackingFile } from '../file-ids/editor-file-ids'
import { findFirstIndexedWorktree } from '../../../../lib/workspace/ownership/worktree-runtime-owner-index'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'

export function deleteUntouchedUntitledFile(getState: () => AppState, file: OpenFile): void {
  if (file.deleteUntouchedOnClose === true) {
    return
  }
  void cleanup().catch(() => {
    // Closing the tab never depends on best-effort placeholder cleanup.
  })

  async function cleanup(): Promise<void> {
    const state = getState()
    const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state), file.worktreeId)
    const context = getEditorFileOperationContext(state, file, worktree?.path ?? null)
    // Remote and WSL UNC deletes bypass Trash and cannot atomically check for external writes.
    if (
      context.target.kind !== 'local' ||
      context.expectedExecutionHostId !== 'local' ||
      file.runtimeEnvironmentId?.trim() ||
      isWslUncPath(file.filePath)
    ) {
      return
    }
    const reopened = () =>
      getState().openFiles.some((candidate) => mayShareEditorBackingFile(candidate, file))
    const { deleteRuntimePath } = await loadChunkWithRetry(
      () => import('@/runtime/files/mutations/runtime-file-mutation-client'),
      { reloadKey: 'untitled-file-cleanup', canRecover: () => false }
    )
    if (reopened()) {
      return
    }
    // An external writer can fill the placeholder while the mutation client loads.
    const stat = await statRuntimePath(context, file.filePath)
    if (stat.size === 0 && !stat.isDirectory && !reopened()) {
      await deleteRuntimePath(context, file.filePath)
    }
  }
}

const EMPTY_DISK_SIGNATURE = getDiskBaselineSignature('')

export function shouldDeleteUntouchedUntitledFile(
  file: OpenFile | undefined,
  hasDraft: boolean
): boolean {
  if (!file?.isUntitled || file.isDirty || hasDraft) {
    return false
  }
  if (file.deleteUntouchedOnClose !== undefined) {
    return isDeferredUntitledFile(file)
  }
  // Legacy placeholders retained outside local Trash must stay in Reopen.
  const generation = file.operationProvenance?.generation
  const host = generation?.authority?.at ?? generation?.route.executionHostId
  return (
    !file.runtimeEnvironmentId?.trim() &&
    !file.externalSshTargetId &&
    (!host || host === 'local') &&
    !isWslUncPath(file.filePath) &&
    (file.lastKnownDiskSignature === undefined ||
      file.lastKnownDiskSignature === EMPTY_DISK_SIGNATURE)
  )
}
