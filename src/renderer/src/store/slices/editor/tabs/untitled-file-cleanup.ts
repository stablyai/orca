import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { mayShareEditorBackingFile } from '../file-ids/editor-file-ids'
import { findFirstIndexedWorktree } from '../../../../lib/workspace/ownership/worktree-runtime-owner-index'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'

const deletionsInFlight = new Set<Promise<void>>()

/** Resolves once every deletion started so far has finished or failed. */
export async function untitledFileDeletionsSettled(): Promise<void> {
  await Promise.all(deletionsInFlight)
}

export function deleteUntouchedUntitledFile(getState: () => AppState, file: OpenFile): void {
  const hasRetainedView = () =>
    getState().openFiles.some((candidate) => mayShareEditorBackingFile(candidate, file))
  if (hasRetainedView()) {
    return
  }
  const state = getState()
  const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state), file.worktreeId)
  const owningRuntimeEnvironmentId = file.runtimeEnvironmentId?.trim()
  let context: ReturnType<typeof getEditorFileOperationContext>
  try {
    context = getEditorFileOperationContext(state, file, worktree?.path ?? null)
  } catch {
    return
  }
  const pairing = captureRuntimeTargetPairing(context.target)
  if (!pairing.isCurrent()) {
    return
  }
  const guarded = { ...context, target: pairing.target }
  // Delete only still-empty placeholders; agents/external editors/paired clients may write unseen content.
  const deletion: Promise<void> = loadChunkWithRetry(
    () => import('@/runtime/files/mutations/runtime-file-mutation-client'),
    { reloadKey: 'untitled-file-cleanup', canRecover: () => false }
  )
    .then(async ({ deleteRuntimePath, deleteRuntimeRelativePath }) => {
      if (!pairing.isCurrent() || hasRetainedView()) {
        return
      }
      const stat = await statRuntimePath(guarded, file.filePath)
      if (stat.size !== 0 || hasRetainedView()) {
        return
      }
      const deletedRemotely = await deleteRuntimeRelativePath(guarded, file.relativePath)
      if (!deletedRemotely && !owningRuntimeEnvironmentId && !hasRetainedView()) {
        // Nobody asked for this delete: a mapped drive's refusal leaves the file.
        await deleteRuntimePath(guarded, file.filePath, false, {
          permanent: isWslUncPath(file.filePath)
        })
      }
    })
    .catch(() => {})
    .finally(() => deletionsInFlight.delete(deletion))
  deletionsInFlight.add(deletion)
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
