import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { mayShareEditorBackingFile } from '../file-ids/editor-file-ids'
import { findFirstIndexedWorktree } from '../../../../lib/workspace/ownership/worktree-runtime-owner-index'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'

export function deleteUntouchedUntitledFile(getState: () => AppState, file: OpenFile): void {
  void cleanup().catch(() => {
    // Closing the tab never depends on best-effort placeholder cleanup.
  })

  async function cleanup(): Promise<void> {
    const state = getState()
    const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state), file.worktreeId)
    const owner = getEditorFileOperationContext(state, file, worktree?.path ?? null)
    const { target, assertCurrent } = captureRuntimeTargetPairing(owner.target, undefined, () => {
      if (getState().openFiles.some((candidate) => mayShareEditorBackingFile(candidate, file))) {
        throw new Error('Untitled file reopened during cleanup')
      }
    })
    assertCurrent()
    const context = { ...owner, target }
    const { deleteRuntimePath, deleteRuntimeRelativePath } = await loadChunkWithRetry(
      () => import('@/runtime/files/mutations/runtime-file-mutation-client'),
      { reloadKey: 'untitled-file-cleanup', canRecover: () => false }
    )
    assertCurrent()
    // An external writer can fill the placeholder while the mutation client loads.
    const stat = await statRuntimePath(context, file.filePath)
    if (stat.size !== 0 || stat.isDirectory) {
      return
    }
    assertCurrent()
    if (target.kind === 'environment') {
      await deleteRuntimeRelativePath(context, file.relativePath)
    } else if (!file.runtimeEnvironmentId?.trim()) {
      await deleteRuntimePath(context, file.filePath)
    }
  }
}

const EMPTY_DISK_SIGNATURE = getDiskBaselineSignature('')

export function shouldDeleteUntouchedUntitledFile(
  file: OpenFile | undefined,
  hasDraft: boolean
): boolean {
  return (
    file?.isUntitled === true &&
    !file.isDirty &&
    !hasDraft &&
    file.deleteUntouchedOnClose !== false &&
    // Saved/reloaded content makes real notes; disk size also catches writes this window missed.
    (file.lastKnownDiskSignature === undefined ||
      file.lastKnownDiskSignature === EMPTY_DISK_SIGNATURE)
  )
}
