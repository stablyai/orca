import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PendingCreationRef } from '../../../../../../shared/sidebar-list/row-types'
import { selectPendingWorktreeCreationKeys } from './pending-worktree-creation-keys'

export function usePendingWorktreeCreationKeys(
  visibility: 'visible' | 'hidden' = 'visible'
): readonly PendingCreationRef[] {
  return useAppStoreKey(
    'pendingWorktreeCreations',
    useShallow((creations) => selectPendingWorktreeCreationKeys(creations, visibility))
  )
}
