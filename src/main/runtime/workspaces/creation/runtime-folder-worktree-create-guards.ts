import { RuntimeLineageError } from '../lineage/runtime-lineage-error'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

/** Refuse folder creates the host can't honor, before anything is registered. */
export function assertFolderWorktreeCreateSupported(
  request: RuntimeManagedWorktreeCreateArgs
): void {
  if (request.lineage?.crossStoreParent && !request.lineage.crossStoreParentInferredFrom) {
    throw new RuntimeLineageError(
      'LINEAGE_PARENT_CONTEXT_CONFLICT',
      "A folder workspace can't have a parent on another machine yet."
    )
  }
  if (request.sparseCheckout) {
    throw new Error('Sparse checkout is not supported for folder-backed repositories.')
  }
}
