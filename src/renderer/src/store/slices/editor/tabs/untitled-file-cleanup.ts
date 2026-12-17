import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { mayShareEditorBackingFile } from '../file-ids/editor-file-ids'
import { findFirstIndexedWorktree } from '../../../../lib/workspace/ownership/worktree-runtime-owner-index'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'

export async function deleteUntouchedUntitledFile(
  getState: () => AppState,
  file: OpenFile
): Promise<void> {
  const hasRetainedView = () =>
    getState().openFiles.some((candidate) => mayShareEditorBackingFile(candidate, file))
  if (hasRetainedView()) {
    return
  }
  const state = getState()
  const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state), file.worktreeId)
  try {
    const owner = getEditorFileOperationContext(state, file, worktree?.path ?? null)
    const pairing = captureRuntimeTargetPairing(owner.target)
    const context = { ...owner, expectedEnvironmentPairingRevision: pairing.revision }
    const assertCurrent = (): void => {
      pairing.assertCurrent()
      if (hasRetainedView()) {
        throw new Error('Untitled file reopened during cleanup')
      }
    }
    const { deleteRuntimePath, deleteRuntimeRelativePath } =
      await import('@/runtime/files/mutations/runtime-file-mutation-client')
    assertCurrent()
    // An external writer can fill the placeholder while the mutation client loads.
    const stat = await statRuntimePath(context, file.filePath, undefined, {
      beforeSend: assertCurrent
    })
    if (stat.size !== 0) {
      return
    }
    assertCurrent()
    if (context.target.kind === 'environment') {
      await deleteRuntimeRelativePath(context, file.relativePath, undefined, assertCurrent)
    } else if (!file.runtimeEnvironmentId?.trim()) {
      await deleteRuntimePath(context, file.filePath)
    }
  } catch {
    // Closing the tab never depends on best-effort placeholder cleanup.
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
