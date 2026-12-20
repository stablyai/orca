import { useAppStoreFields } from '../../use-app-store-keys'
import { selectMaximizedGroupId } from './tab-group-maximize'

const MAXIMIZED_GROUP_KEYS = [
  'maximizedGroupIdByWorktree',
  'activeGroupIdByWorktree',
  'layoutByWorktree'
] as const

export function useMaximizedGroupId(worktreeId: string): string | undefined {
  return useAppStoreFields(MAXIMIZED_GROUP_KEYS, (state) =>
    selectMaximizedGroupId(state, worktreeId)
  )
}
