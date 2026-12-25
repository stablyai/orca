import type { AppState } from '@/store/types'
import type { PendingCreationRef } from '../../../../../../shared/sidebar-list/row-types'
import { pendingWorktreeCreationIsVisible } from '@/lib/workspace/creation/pending-worktree-creation'

// Why frozen: the sidebar row model is always mounted and this list is empty
// almost always, so one shared identity serves every read.
export const EMPTY_PENDING_WORKTREE_CREATION_KEYS: string[] = Object.freeze(
  []
) as unknown as string[]

const keysBySource = new WeakMap<object, { visible: string[]; hidden: string[] }>()

/** Cache creationId/repoId keys per slice; split on the first space because UUID creation IDs cannot contain spaces. */
export function selectPendingWorktreeCreationKeys(
  pendingWorktreeCreations: AppState['pendingWorktreeCreations'] | undefined,
  visibility: 'visible' | 'hidden' = 'visible'
): string[] {
  if (!pendingWorktreeCreations) {
    return EMPTY_PENDING_WORKTREE_CREATION_KEYS
  }
  const cached = keysBySource.get(pendingWorktreeCreations)
  if (cached) {
    return cached[visibility]
  }
  const keys: { visible: string[]; hidden: string[] } = { visible: [], hidden: [] }
  for (const creation of Object.values(pendingWorktreeCreations)) {
    const { ephemeralVmRecipe, repoId } = creation.request
    keys[pendingWorktreeCreationIsVisible(creation) ? 'visible' : 'hidden'].push(
      `${creation.creationId} ${ephemeralVmRecipe?.useRemoteDefaultRef ? ephemeralVmRecipe.sourceRepoId : repoId}`
    )
  }
  if (keys.visible.length === 0) {
    keys.visible = EMPTY_PENDING_WORKTREE_CREATION_KEYS
  }
  if (keys.hidden.length === 0) {
    keys.hidden = EMPTY_PENDING_WORKTREE_CREATION_KEYS
  }
  keysBySource.set(pendingWorktreeCreations, keys)
  return keys[visibility]
}

const EMPTY_PENDING_CREATION_REFS: PendingCreationRef[] = []

/** The row plan's creation refs from selectPendingWorktreeCreationKeys keys. */
export function toPendingCreationRefs(keys: readonly string[]): PendingCreationRef[] {
  return keys.length === 0
    ? EMPTY_PENDING_CREATION_REFS
    : keys.map((key) => {
        const separator = key.indexOf(' ')
        return { creationId: key.slice(0, separator), repoId: key.slice(separator + 1) }
      })
}
