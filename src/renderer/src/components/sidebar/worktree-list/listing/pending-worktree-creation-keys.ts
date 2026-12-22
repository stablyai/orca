import type { AppState } from '@/store/types'
import type { PendingCreationRef } from '../../../../../../shared/sidebar-list/row-types'
import {
  pendingWorktreeCreationIsVisible,
  type WorktreeCreationRequest
} from '@/lib/workspace/creation/pending-worktree-creation'

type CreationKeys = { visible: PendingCreationRef[]; hidden: PendingCreationRef[] }
const keysBySource = new WeakMap<object, CreationKeys>()
const keyByRequest = new WeakMap<WorktreeCreationRequest, PendingCreationRef>()
const EMPTY: readonly PendingCreationRef[] = []

export function selectPendingWorktreeCreationKeys(
  pendingWorktreeCreations: AppState['pendingWorktreeCreations'] | undefined,
  visibility: keyof CreationKeys = 'visible'
): readonly PendingCreationRef[] {
  if (!pendingWorktreeCreations) {
    return EMPTY
  }
  let keys = keysBySource.get(pendingWorktreeCreations)
  if (!keys) {
    keys = { visible: [], hidden: [] }
    for (const creation of Object.values(pendingWorktreeCreations)) {
      const { creationId, request } = creation
      // Reuse the key across progress updates so shallow subscribers need no new row plan.
      let key = keyByRequest.get(request)
      if (key?.creationId !== creationId) {
        key = {
          creationId,
          inWindow: true,
          repoId: request.repoId,
          hostId: request.workspaceRunContext?.hostId ?? request.executionHostId
        }
        keyByRequest.set(request, key)
      }
      keys[pendingWorktreeCreationIsVisible(creation) ? 'visible' : 'hidden'].push(key)
    }
    keysBySource.set(pendingWorktreeCreations, keys)
  }
  return keys[visibility].length ? keys[visibility] : EMPTY
}
