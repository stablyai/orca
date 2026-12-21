import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  isRelocatableLocalRepo,
  useLocateMovedProject
} from '@/lib/workspace/paths/use-locate-moved-project'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'

export function isMissingWorkingDirectoryTerminalError(error: string): boolean {
  return (
    (error.includes('Working directory "') &&
      (error.includes('" does not exist.') || error.includes('" is not a directory.'))) ||
    error.includes('folder_workspace_path_missing') ||
    error.includes('folder_workspace_path_not_directory')
  )
}

export function useTerminalMovedFolderRecovery(args: {
  error: string | null
  worktreeId: string | null
  paneOnClient: boolean
  onRelocated: () => void
}): {
  locating: boolean
  onLocateFolder: (() => void) | undefined
} {
  const active = Boolean(
    args.paneOnClient &&
    args.error &&
    args.worktreeId &&
    isMissingWorkingDirectoryTerminalError(args.error)
  )
  const repoId = active && args.worktreeId ? getRepoIdFromWorktreeId(args.worktreeId) : null
  const repo = useAppStoreKeyWhen(
    repoId !== null,
    'repos',
    (repos) =>
      repoId
        ? (repos.find((entry) => entry.id === repoId && isRelocatableLocalRepo(entry)) ?? null)
        : null,
    null
  )
  const { isMissing, locating, locate } = useLocateMovedProject(repo, {
    enabled: active,
    onRelocated: args.onRelocated
  })
  return {
    locating,
    onLocateFolder: active && isMissing ? () => void locate() : undefined
  }
}
