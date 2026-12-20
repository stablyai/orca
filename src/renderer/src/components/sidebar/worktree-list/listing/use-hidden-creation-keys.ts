import { useShallow } from '@/store/shallow'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectPendingWorktreeCreationKeys as creationKeys } from './pending-worktree-creation-keys'

/** Keys of pending creations the sidebar keeps hidden until they settle. */
export function useHiddenCreationKeys(): ReturnType<typeof creationKeys> {
  return useAppStoreKey(
    'pendingWorktreeCreations',
    useShallow((s) => creationKeys(s, 'hidden'))
  )
}
