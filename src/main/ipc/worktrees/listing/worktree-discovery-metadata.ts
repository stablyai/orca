import type { Store } from '../../../persistence/loading-store/store'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { ProjectHostSetup } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { getProjectHostSetupWorktreeMeta } from '../../../../shared/project/host-setup/project-host-setup-lookup'
import {
  hostWorktreeTargetForRepo,
  readWorktreeMetaForRepo
} from '../../../persistence/host-qualified-worktree-meta'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import { randomUUID } from 'node:crypto'

type ProjectHostSetupReader = {
  getProjectHostSetups(): readonly ProjectHostSetup[]
}

export function getProjectHostSetupMetaUpdates(
  store: ProjectHostSetupReader,
  repo: Repo,
  existing?: WorktreeMeta
): Partial<Pick<WorktreeMeta, 'projectId' | 'hostId' | 'projectHostSetupId'>> {
  const ownership = getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
  const sameSetup =
    existing?.projectHostSetupId === undefined ||
    existing.projectHostSetupId === ownership.projectHostSetupId
  return {
    // Repair legacy project identity only when host setup still matches.
    ...(sameSetup && existing?.projectId !== ownership.projectId
      ? { projectId: ownership.projectId }
      : {}),
    ...(sameSetup && existing?.hostId === undefined ? { hostId: ownership.hostId } : {}),
    ...(existing?.projectHostSetupId === undefined
      ? { projectHostSetupId: ownership.projectHostSetupId }
      : {})
  }
}

export function singleReadyProjectHostSetup(
  setups: readonly ProjectHostSetup[] | undefined,
  repo: Repo
): ProjectHostSetup | undefined {
  const hostId = getRepoExecutionHostId(repo)
  let matched: ProjectHostSetup | undefined
  for (const setup of setups ?? []) {
    if (setup.repoId !== repo.id || setup.hostId !== hostId || setup.setupState !== 'ready') {
      continue
    }
    if (matched) {
      // Two ready setups are not one owner.
      return undefined
    }
    matched = setup
  }
  return matched
}

export function createProjectHostSetupStamp(
  store: {
    getProjectHostSetups?: () => readonly ProjectHostSetup[]
    setWorktreeMeta: Store['setWorktreeMeta']
  },
  repo: Repo,
  hostId: ExecutionHostId,
  repoOwnerCount: number
) {
  const readySetup = singleReadyProjectHostSetup(store.getProjectHostSetups?.(), repo)
  return (
    id: string,
    existing: WorktreeMeta | undefined,
    listed: WorktreeMeta | undefined
  ): WorktreeMeta | undefined => {
    // Single-owner lookup can return another host's row; writing here would mint a new identity.
    if (existing?.hostId && existing.hostId !== hostId) {
      return undefined
    }
    const ownershipUpdates = projectHostSetupOwnershipUpdates(readySetup, repo, existing)
    const stampIdentity =
      !existing?.instanceId && (Boolean(existing) || (!listed && repoOwnerCount === 1))
    if (!stampIdentity && !(existing && Object.keys(ownershipUpdates).length > 0)) {
      return undefined
    }
    try {
      return store.setWorktreeMeta(hostWorktreeTarget({ id, hostId }), ownershipUpdates)
    } catch (error) {
      // An ambiguous alias stays readable; this refusal must not fail the repo listing.
      if (
        error instanceof Error &&
        error.message === 'Worktree identity is ambiguous for this host and locator.'
      ) {
        return undefined
      }
      throw error
    }
  }
}

export function projectHostSetupOwnershipUpdates(
  setup: ProjectHostSetup | undefined,
  repo: Repo,
  existing?: WorktreeMeta
): Partial<Pick<WorktreeMeta, 'projectId' | 'hostId' | 'projectHostSetupId'>> {
  if (!setup) {
    return {}
  }
  return getProjectHostSetupMetaUpdates({ getProjectHostSetups: () => [setup] }, repo, existing)
}

// First-discovered worktrees need activity timestamps to avoid sinking to the bottom of Recent.
export function resolveWorktreeMetaWithDiscoveryBackfill(
  store: Store,
  repo: Repo,
  worktreeId: string,
  allMetaOverride?: Record<string, WorktreeMeta>,
  repoOwnerCount = store.getRepos().filter((candidate) => candidate.id === repo.id).length
): WorktreeMeta {
  const target = hostWorktreeTargetForRepo(worktreeId, repo)
  const allMeta = allMetaOverride ?? store.getAllWorktreeMeta?.()
  // Use locator-keyed metadata only when no snapshot is available.
  const legacyMeta = allMeta === undefined ? store.getWorktreeMeta?.(worktreeId) : undefined
  const existing =
    readWorktreeMetaForRepo(store, worktreeId, repo) ??
    getRepoOwnedWorktreeMeta(
      repo,
      worktreeId,
      allMeta ?? (legacyMeta ? { [worktreeId]: legacyMeta } : {}),
      repoOwnerCount
    )
  const ownershipUpdates = getProjectHostSetupMetaUpdates(store, repo, existing)
  if (existing) {
    const updates = {
      ...(!existing.instanceId ? { instanceId: randomUUID() } : {}),
      ...ownershipUpdates
    }
    if (Object.keys(updates).length > 0) {
      // Discovery backfills lineage and routing for profiles whose metadata predates them.
      return store.setWorktreeMeta(target, updates)
    }
    return existing
  }
  return store.setWorktreeMeta(target, {
    lastActivityAt: Date.now(),
    ...ownershipUpdates
  })
}
