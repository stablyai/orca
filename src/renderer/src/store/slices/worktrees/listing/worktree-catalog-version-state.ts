import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  isWorktreeCatalogVersion,
  isWorktreeCatalogVersionBefore,
  laterWorktreeCatalogVersion,
  type WorktreeCatalogVersion
} from '../../../../../../shared/worktree/catalog/catalog-version'
import type { AppState } from '../../../types'
import type { RepoKind } from '../../../../../../shared/repository/repo-types'
import { getRepoKind } from '../../../../../../shared/repository/repo-kind'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'

/** Keep newest applied version per repo/host; delayed pre-create/remove listings must not undo replies, regardless of arrival order. */

export type WorktreeCatalogVersionState = Pick<AppState, 'worktreeCatalogVersionByRepoHost'>

export function worktreeCatalogVersionKey(repoId: string, hostId: ExecutionHostId): string {
  return `${repoId}\0${hostId}`
}

/** A publication older than one already applied for this repo and host must not be applied. */
export function isStaleWorktreeCatalogPublication(
  state: WorktreeCatalogVersionState & Partial<Pick<AppState, 'repos'>>,
  repoId: string,
  hostId: ExecutionHostId,
  version: WorktreeCatalogVersion | undefined,
  repoKind?: RepoKind,
  ownerMayBeMissing = false
): boolean {
  if (repoKind !== undefined && state.repos) {
    const current = findIndexedRepoOwnerForHost(state.repos, repoId, hostId)
    // A folder reply needs its owner row to scope cleanup to the folder's path.
    if (current ? getRepoKind(current) !== repoKind : !ownerMayBeMissing || repoKind === 'folder') {
      return true
    }
  }
  if (!isWorktreeCatalogVersion(version)) {
    // Why: a host that predates the stamp, or sends a shape this client cannot order, gets today's
    // behavior; the field is optional on the wire.
    return false
  }
  const applied = state.worktreeCatalogVersionByRepoHost[worktreeCatalogVersionKey(repoId, hostId)]
  return applied !== undefined && isWorktreeCatalogVersionBefore(version, applied)
}

/** The state patch that records `version` as applied, or nothing when it moves nothing. */
export function appliedWorktreeCatalogVersionPatch(
  state: WorktreeCatalogVersionState,
  repoId: string,
  hostId: ExecutionHostId,
  version: WorktreeCatalogVersion | undefined
): Partial<WorktreeCatalogVersionState> {
  if (!isWorktreeCatalogVersion(version)) {
    return {}
  }
  const key = worktreeCatalogVersionKey(repoId, hostId)
  const applied = state.worktreeCatalogVersionByRepoHost[key]
  const next = laterWorktreeCatalogVersion(applied, version)
  if (next === applied) {
    return {}
  }
  return {
    worktreeCatalogVersionByRepoHost: { ...state.worktreeCatalogVersionByRepoHost, [key]: next }
  }
}
