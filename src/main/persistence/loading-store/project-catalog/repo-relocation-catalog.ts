import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { Repo } from '../../../../shared/repository/repo-types'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import {
  REPO_CATALOG_DOMAINS,
  WORKTREE_IDENTITY_MIGRATION_DOMAINS
} from '../../profile-save-domains'
import {
  applyRepoRelocationToState,
  type RepoRelocationPersistenceOptions
} from '../../tracking-repos/repo-relocation-persistence'
import { findRepoRowForHostScopedWrite } from '../../tracking-repos/repo-update-operations'
import { scheduleSave } from '../profile-writing/write-scheduling'
import {
  hydrateRepo,
  repoLifecycleOperationsContext,
  syncProjectHostSetupCompatibilityState,
  type RepoLifecycleOwner
} from './repo-lifecycle-delegates'

export type PendingRepoRelocation = {
  pairs: [string, string][]
  remainingChatPairs?: [string, string][]
  remainingHistoryPairs?: [string, string][]
  chats: boolean
  histories: boolean
}

// The recovery record is saved with the path but never projected to RPC clients.
export type RelocatableRepo = Repo & { pendingRelocation?: PendingRepoRelocation }

function currentRow(owner: RepoLifecycleOwner, target: Repo): RelocatableRepo {
  const { repos } = owner[repoLifecycleOperationsContext].runtime.state
  const row = findRepoRowForHostScopedWrite(repos, target.id, getRepoExecutionHostId(target))
  if (!row || row.path !== target.path) {
    throw new Error('The project changed during relocation. Check its current path and retry.')
  }
  return row
}

export function pendingRepoRelocation(
  owner: RepoLifecycleOwner,
  target: Repo
): PendingRepoRelocation | undefined {
  return currentRow(owner, target).pendingRelocation
}

export function saveRepoRelocationProgress(
  owner: RepoLifecycleOwner,
  target: Repo,
  pending: PendingRepoRelocation
): void {
  const context = owner[repoLifecycleOperationsContext]
  const row = currentRow(owner, target)
  const updated = { ...row }
  if (pending.chats || pending.histories) {
    updated.pendingRelocation = pending
  } else {
    delete updated.pendingRelocation
  }
  context.runtime.state.repos = context.runtime.state.repos.map((candidate) =>
    candidate === row ? updated : candidate
  )
  scheduleSave(context.scheduling, REPO_CATALOG_DOMAINS)
}

export function commitRepoRelocation(
  owner: RepoLifecycleOwner,
  target: Repo,
  newPath: string,
  worktreeIds: ReadonlyMap<string, string>,
  options?: RepoRelocationPersistenceOptions
): { repo: Repo; oldPath: string } {
  const context = owner[repoLifecycleOperationsContext]
  const state = context.runtime.state
  const row = currentRow(owner, target)
  if (row.pendingRelocation) {
    throw new Error('Finish the pending relocation at the current path first.')
  }
  const destination = normalizeRuntimePathForComparison(newPath)
  const hostId = getRepoExecutionHostId(row)
  if (
    state.repos.some(
      (other) =>
        other !== row &&
        getRepoExecutionHostId(other) === hostId &&
        normalizeRuntimePathForComparison(other.path) === destination
    )
  ) {
    throw new Error(`Another project is already registered at ${newPath}.`)
  }
  const repo: RelocatableRepo = {
    ...row,
    pendingRelocation: { pairs: [...worktreeIds], chats: true, histories: true }
  }
  applyRepoRelocationToState(state, repo, row.path, newPath, worktreeIds, options)
  state.repos = state.repos.map((candidate) => (candidate === row ? repo : candidate))
  bumpLocalWorktreeScanGeneration(repo.id)
  syncProjectHostSetupCompatibilityState(owner)
  scheduleSave(context.scheduling, [
    ...REPO_CATALOG_DOMAINS,
    ...WORKTREE_IDENTITY_MIGRATION_DOMAINS,
    'automations'
  ])
  return { repo: hydrateRepo(owner, repo), oldPath: row.path }
}
