import {
  getRepoDialableSshTargetId,
  getSshTargetIdForExecutionHost,
  toSshExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../../../../shared/repository/repo-host-identity'
import {
  selectWorktreesByRepo,
  selectDetectedWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '../../../types'

type ProjectCatalog = Pick<AppState, 'repos' | 'projectHostSetups'>
type Setup = ProjectCatalog['projectHostSetups'][number]
type Repo = ProjectCatalog['repos'][number]

function setupTarget(setup: Setup): string | null {
  if (
    setup.runtimeOwnerEnvironmentId ||
    (setup.executionHostId && setup.executionHostId !== setup.hostId)
  ) {
    return null
  }
  return getSshTargetIdForExecutionHost(setup.hostId)
}

function sameSetup(a: Setup, b: Setup): boolean {
  return (
    a.id === b.id &&
    a.hostId === b.hostId &&
    a.projectId === b.projectId &&
    a.repoId === b.repoId &&
    a.path === b.path &&
    a.createdAt === b.createdAt &&
    setupTarget(a) === setupTarget(b)
  )
}

function sameRepo(a: Repo, b: Repo): boolean {
  return (
    a.id === b.id &&
    a.path === b.path &&
    a.addedAt === b.addedAt &&
    getRepoDialableSshTargetId(a) === getRepoDialableSshTargetId(b)
  )
}

export function isRuntimeSshTargetReused(
  state: AppState,
  original: ProjectCatalog,
  worktreeId: string,
  targetId: string
): boolean {
  const hostId = toSshExecutionHostId(targetId)
  const other = (row: { id: string; hostId?: string }) =>
    row.id !== worktreeId && row.hostId === hostId
  return (
    Object.values(selectWorktreesByRepo(state)).some((rows) => rows.some(other)) ||
    Object.values(selectDetectedWorktreesByRepo(state)).some(({ worktrees }) =>
      worktrees.some(other)
    ) ||
    state.projectHostSetups.some(
      (setup) =>
        setup.hostId === hostId &&
        !original.projectHostSetups.some((prior) => sameSetup(setup, prior))
    ) ||
    state.repos.some(
      (repo) =>
        getRepoDialableSshTargetId(repo) === targetId &&
        !original.repos.some((prior) => sameRepo(repo, prior))
    )
  )
}

// A destroyed VM only authorizes cleanup of its original desktop SSH bindings.
export async function purgeOrphanedRuntimeSshProjects(
  get: () => AppState,
  original: ProjectCatalog,
  destroyedSshTargetIds: string[],
  canCleanup: (targetId: string) => boolean
): Promise<void> {
  if (!destroyedSshTargetIds.length) {
    return
  }
  const destroyed = new Set(destroyedSshTargetIds)
  const purged = new Set<string>()
  for (const setup of original.projectHostSetups) {
    const targetId = setupTarget(setup)
    if (
      !targetId ||
      !destroyed.has(targetId) ||
      !canCleanup(targetId) ||
      !get().projectHostSetups.some((current) => sameSetup(current, setup))
    ) {
      continue
    }
    try {
      const result = await get().deleteProjectHostSetup({ setupId: setup.id, hostId: setup.hostId })
      if (result?.repo) {
        purged.add(getRepoHostIdentityForParts(result.repo.id, setup.hostId))
      }
    } catch (error) {
      console.error('Failed to purge orphaned per-workspace-env project:', error)
    }
  }
  // A projection refresh can prune the setup before its repo.
  for (const repo of original.repos) {
    const targetId = getRepoDialableSshTargetId(repo)
    if (
      !targetId ||
      !destroyed.has(targetId) ||
      purged.has(getRepoHostIdentity(repo)) ||
      !canCleanup(targetId) ||
      !get().repos.some((current) => sameRepo(current, repo))
    ) {
      continue
    }
    try {
      await get().removeProject(repo.id, {
        hostId: toSshExecutionHostId(targetId),
        automaticCleanup: true
      })
    } catch (error) {
      console.error('Failed to purge orphaned per-workspace-env repo:', error)
    }
  }
}
