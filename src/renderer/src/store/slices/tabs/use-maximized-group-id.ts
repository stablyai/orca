import { useAppStoreEntry } from '../../use-app-store-keys'

export function useMaximizedGroupId(worktreeId: string): string | undefined {
  const maximizedGroupId = useAppStoreEntry('maximizedGroupIdByWorktree', worktreeId)
  const activeGroupId = useAppStoreEntry('activeGroupIdByWorktree', worktreeId)
  const layout = useAppStoreEntry('layoutByWorktree', worktreeId)
  return maximizedGroupId !== undefined &&
    activeGroupId === maximizedGroupId &&
    layout?.type === 'split'
    ? maximizedGroupId
    : undefined
}
