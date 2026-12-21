import { useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  WorktreeVisibilityDefaults,
  Repo
} from '../../../../../../shared/repository/repo-types'
import { getRepoOwnerWorktreeVisibilityDefaults } from '../../../../store/slices/worktrees/listing/worktree-visibility-defaults-by-host'

export function useRepoOwnerVisibilityDefaults(
  repo: Repo | null
): WorktreeVisibilityDefaults | undefined {
  const settings = useAppStoreKey('settings')
  const defaultsByHost = useAppStoreKey('worktreeVisibilityDefaultsByHost')
  return repo ? getRepoOwnerWorktreeVisibilityDefaults(repo, settings, defaultsByHost) : undefined
}
