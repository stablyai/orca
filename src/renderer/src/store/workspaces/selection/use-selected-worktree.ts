import { useAppStore } from '../../index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { selectKnownWorktreeById, selectFileListWorktree } from './known-worktree-selection'

export const useActiveWorktreeId = () => useAppStoreKey('activeWorktreeId')

export const useWorktreeById = (worktreeId: string | null, executionHostId?: ExecutionHostId) =>
  useAppStore((s) => selectKnownWorktreeById(s, worktreeId, executionHostId))

export const useFileListWorktree = (worktreeId: string | null, folderHostId?: ExecutionHostId) =>
  useAppStore((s) => selectFileListWorktree(s, worktreeId, folderHostId))

export const useActiveWorktree = () => {
  const activeWorktreeId = useActiveWorktreeId()
  return useAppStore((s) =>
    activeWorktreeId
      ? (s.getKnownWorktreeById(activeWorktreeId, s.activeWorkspaceExecutionHostId ?? undefined) ??
        null)
      : null
  )
}
