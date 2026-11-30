import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { projectCachedWorktreeRemovals } from '../../../workspaces/removal/worktree-removal-listing'
import { projectHostedResolvedWorktreeRows } from '../../../workspaces/catalog/worker/worktree-catalog-host-client'
import {
  projectRepoWorktreeRows,
  stampRepoWorktreeRows,
  worktreeRowMemoRepoKey,
  type RepoWorktreeRow,
  type RepoWorktreeRowDeps,
  type RepoWorktreeRowsScan
} from './repo-worktree-row-resolution'

type HostedProjectionBatchItem = {
  repoIndex: number
  repo: Repo
  repoKey: string
  scan: RepoWorktreeRowsScan
  expectedHostId: ExecutionHostId
  unmemoizedIndices: number[]
  unmemoizedWorktrees: GitWorktreeInfo[]
  metaById: Record<string, WorktreeMeta>
  repoOwnerCount: number
  stamped: Map<string, WorktreeMeta>
  ownedMeta: Map<string, WorktreeMeta | undefined>
  rows: (RepoWorktreeRow | undefined)[]
}

export async function resolveFleetWorktreeRowsHosted(
  deps: RepoWorktreeRowDeps,
  repos: readonly Repo[],
  metaById: Record<string, WorktreeMeta>,
  scanRepo: (repo: Repo, repoOwnerCount: number) => Promise<RepoWorktreeRowsScan>,
  repoOwnerCountFor: (repoId: string) => number
): Promise<RepoWorktreeRow[][]> {
  const scans: (RepoWorktreeRowsScan | null)[] = await Promise.all(
    repos.map((repo) =>
      isFolderRepo(repo) ? Promise.resolve(null) : scanRepo(repo, repoOwnerCountFor(repo.id))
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
    const expectedHostId = getRepoExecutionHostId(repo)
    const repoKey = worktreeRowMemoRepoKey(repo)
    const ownedMeta = new Map<string, WorktreeMeta | undefined>()
    const stamped = stampRepoWorktreeRows(deps, repo, scan, metaById, repoOwnerCount, ownedMeta)
    const rows: (RepoWorktreeRow | undefined)[] = Array.from(
      { length: scan.worktrees.length },
      () => undefined
    )
    const unmemoizedIndices: number[] = []
    const unmemoizedWorktrees: GitWorktreeInfo[] = []
    const repoMetaById: Record<string, WorktreeMeta> = {}
    const liveIds = deps.rowMemo ? new Set<string>() : undefined
    for (let j = 0; j < scan.worktrees.length; j += 1) {
      const git = scan.worktrees[j]
      const worktreeId = composeWorktreeId(repo.id, git.path)
      liveIds?.add(worktreeId)
      const meta = stamped.get(worktreeId) ?? ownedMeta.get(worktreeId)
      const cached = deps.rowMemo?.peek(repoKey, worktreeId, {
        repoId: repo.id,
        repoDisplayName: repo.displayName,
        expectedHostId,
        git,
        meta
      })
      if (cached) {
        rows[j] = cached
      } else {
        unmemoizedIndices.push(j)
        unmemoizedWorktrees.push(git)
        if (meta !== undefined) {
          repoMetaById[worktreeId] = meta
        }
      }
    }
    if (liveIds) {
      deps.rowMemo?.keepOnly(repoKey, liveIds)
    }
    if (unmemoizedWorktrees.length === 0) {
      const resolved = rows.filter((row): row is RepoWorktreeRow => row !== undefined)
      perRepoWorktrees[i] =
        expectedHostId === LOCAL_EXECUTION_HOST_ID
          ? projectCachedWorktreeRemovals(repo.id, scan, resolved, (row) => row.id)
          : resolved
      continue
    }
    hostedBatch.push({
      repoIndex: i,
      repo,
      repoKey,
      scan,
      expectedHostId,
      unmemoizedIndices,
      unmemoizedWorktrees,
      metaById: repoMetaById,
      repoOwnerCount,
      stamped,
      ownedMeta,
      rows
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
        worktrees: item.unmemoizedWorktrees,
        metaById: item.metaById
      })),
      lineageById: {}
    })
    for (let k = 0; k < hostedBatch.length; k += 1) {
      const item = hostedBatch[k]
      const computed = projected[k] ?? []
      for (let m = 0; m < item.unmemoizedIndices.length; m += 1) {
        const row = computed[m]
        if (!row) {
          continue
        }
        const git = item.unmemoizedWorktrees[m]
        const worktreeId = row.id
        const meta = item.metaById[worktreeId]
        item.rows[item.unmemoizedIndices[m]] = deps.rowMemo
          ? deps.rowMemo.rowFor(
              item.repoKey,
              worktreeId,
              {
                repoId: item.repo.id,
                repoDisplayName: item.repo.displayName,
                expectedHostId: item.expectedHostId,
                git,
                meta
              },
              () => row
            )
          : row
      }
      const resolved = item.rows.filter((row): row is RepoWorktreeRow => row !== undefined)
      perRepoWorktrees[item.repoIndex] =
        item.expectedHostId === LOCAL_EXECUTION_HOST_ID
          ? projectCachedWorktreeRemovals(item.repo.id, item.scan, resolved, (row) => row.id)
          : resolved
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
