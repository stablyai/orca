import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { projectCachedWorktreeRemovals } from '../../../workspaces/removal/worktree-removal-listing'
import { projectHostedResolvedWorktreeRows } from '../../../workspaces/catalog/worker/worktree-catalog-host-client'
import {
  projectRepoWorktreeRows,
  scanRepoWorktreeRows,
  stampRepoWorktreeRows,
  type RepoWorktreeRow,
  type RepoWorktreeRowDeps,
  type RepoWorktreeRowsScan
} from './repo-worktree-row-resolution'

type HostedProjectionBatchItem = {
  repoIndex: number
  repo: Repo
  scan: RepoWorktreeRowsScan
  expectedHostId: ExecutionHostId
  metaById: Record<string, WorktreeMeta>
  repoOwnerCount: number
  stamped: Map<string, WorktreeMeta>
  ownedMeta: Map<string, WorktreeMeta | undefined>
}

export async function resolveFleetWorktreeRowsHosted(
  deps: RepoWorktreeRowDeps,
  repos: readonly Repo[],
  metaById: Record<string, WorktreeMeta>,
  projectRuntimeByRepoId: ReadonlyMap<string, ProjectExecutionRuntimeResolution>,
  repoOwnerCountFor: (repoId: string) => number
): Promise<RepoWorktreeRow[][]> {
  const scans: (RepoWorktreeRowsScan | null)[] = await Promise.all(
    repos.map((repo) =>
      isFolderRepo(repo)
        ? Promise.resolve(null)
        : scanRepoWorktreeRows(deps, repo, projectRuntimeByRepoId, repoOwnerCountFor(repo.id))
    )
  )
  const perRepoWorktrees: RepoWorktreeRow[][] = Array.from({ length: repos.length }, () => [])
  const hostedBatch: HostedProjectionBatchItem[] = []
  for (let i = 0; i < repos.length; i += 1) {
    const repo = repos[i]
    const repoOwnerCount = repoOwnerCountFor(repo.id)
    const scan = scans[i]
    if (isFolderRepo(repo) || !scan || scan.worktrees.length === 0) {
      perRepoWorktrees[i] = projectRepoWorktreeRows(deps, repo, scan, metaById, repoOwnerCount)
      continue
    }
    const ownedMeta = new Map<string, WorktreeMeta | undefined>()
    const stamped = stampRepoWorktreeRows(deps, repo, scan, metaById, repoOwnerCount, ownedMeta)
    const repoMetaById: Record<string, WorktreeMeta> = {}
    for (let j = 0; j < scan.worktrees.length; j += 1) {
      const worktreeId = `${repo.id}::${scan.worktrees[j].path}`
      const meta = stamped.get(worktreeId) ?? ownedMeta.get(worktreeId)
      if (meta !== undefined) {
        repoMetaById[worktreeId] = meta
      }
    }
    hostedBatch.push({
      repoIndex: i,
      repo,
      scan,
      expectedHostId: getRepoExecutionHostId(repo),
      metaById: repoMetaById,
      repoOwnerCount,
      stamped,
      ownedMeta
    })
  }
  if (hostedBatch.length === 0) {
    return perRepoWorktrees
  }
  try {
    const projected = await projectHostedResolvedWorktreeRows({
      repos: hostedBatch.map((item) => ({
        repo: item.repo,
        expectedHostId: item.expectedHostId,
        worktrees: item.scan.worktrees,
        metaById: item.metaById
      })),
      lineageById: {}
    })
    for (let k = 0; k < hostedBatch.length; k += 1) {
      const item = hostedBatch[k]
      const rows = projected[k] ?? []
      perRepoWorktrees[item.repoIndex] =
        item.expectedHostId === LOCAL_EXECUTION_HOST_ID
          ? projectCachedWorktreeRemovals(item.repo.id, item.scan, rows, (row) => row.id)
          : rows
    }
  } catch (error) {
    console.warn(
      '[worktree-catalog] resolved worktree projection host unavailable; falling back in-process:',
      error instanceof Error ? error.message : String(error)
    )
    for (const item of hostedBatch) {
      perRepoWorktrees[item.repoIndex] = projectRepoWorktreeRows(
        deps,
        item.repo,
        item.scan,
        metaById,
        item.repoOwnerCount,
        item.stamped,
        item.ownedMeta
      )
    }
  }
  return perRepoWorktrees
}
