import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { worktreeCatalogVersionKey } from './worktree-catalog-version-state'
import type { AppState } from '../../../types'
import { isCurrentDetectedWorktreeRefresh } from './detected-worktree-refresh-admission'
import { getCurrentDirectSshAuthority } from './direct-ssh-authority'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  AdmittedDetectedWorktreeRefresh,
  WorktreeCatalogAuthority,
  WorktreeSliceGet
} from './worktree-slice-types'

// The catalog authority survives metadata edits and identical listings on one connection.
const lastApplied = new WeakMap<WorktreeCatalogAuthority, number>()

export function noteAppliedSshScan(
  get: WorktreeSliceGet,
  repoId: string,
  refresh: AdmittedDetectedWorktreeRefresh
): void {
  const { providerSequence, directSshAuthority, executionHostId, result } = refresh
  if (directSshAuthority && providerSequence !== undefined && result.authoritative) {
    const key = worktreeCatalogVersionKey(repoId, executionHostId)
    const catalog = get().worktreeCatalogAuthorityByRepoHost?.[key]
    if (catalog && (lastApplied.get(catalog) ?? 0) < providerSequence) {
      lastApplied.set(catalog, providerSequence)
    }
  }
}

type RefreshFailure = WorktreeCatalogAuthority & {
  error: unknown
  connectionId: string | null
  ssh?: { repoId: string; path: string; requestedAfter: number }
}

export function isCurrentRefreshFailure(
  state: Pick<AppState, 'repos' | 'sshConnectionStates' | 'worktreeCatalogAuthorityByRepoHost'>,
  failure: RefreshFailure
): boolean {
  const { ssh, executionHostId } = failure
  if (ssh) {
    const owner = findIndexedRepoOwnerForHost(state.repos, ssh.repoId, executionHostId)
    const key = worktreeCatalogVersionKey(ssh.repoId, executionHostId)
    const catalog = state.worktreeCatalogAuthorityByRepoHost?.[key]
    if (
      !owner ||
      owner.path !== ssh.path ||
      (catalog && (lastApplied.get(catalog) ?? 0) > ssh.requestedAfter) ||
      (!failure.directSshAuthority && getCurrentDirectSshAuthority(state, executionHostId))
    ) {
      return false
    }
  }
  return isCurrentDetectedWorktreeRefresh(state, failure)
}

export type WorktreeRefreshResult = {
  repoId: string
  hostId: ExecutionHostId
  refresh: AdmittedDetectedWorktreeRefresh | null
  failure?: RefreshFailure
}
