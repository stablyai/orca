import { realpath } from 'node:fs/promises'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import {
  buildKnownOrcaWorkspaceLayouts,
  toDetectedWorktree
} from '../../../../shared/worktree/visibility/ownership'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '../../../../shared/worktree/visibility/visibility-sources'
import {
  areWorktreePathsEqual,
  dedupeWorktreesByPath
} from '../../../git/worktrees/catalog/worktree-path-comparison'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import type { RepoWorktreeRow } from '../../../runtime/workspaces/catalog/repo-worktree-row-resolution'
import { collapsePathEqualWorktreeRows } from '../path-equal-worktree-rows'
import type {
  HostSetupOwnershipMeta,
  WorktreeCatalogWorkerRequest,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'

async function preserveFolderUpgradeWorktreePathAsync(
  repo: Repo,
  worktrees: GitWorktreeInfo[]
): Promise<GitWorktreeInfo[]> {
  const gitRoot = repo.folderUpgradeGitRootPath
  if (repo.kind !== 'git' || typeof gitRoot !== 'string' || !gitRoot) {
    return worktrees
  }
  let matches = areWorktreePathsEqual(repo.path, gitRoot)
  if (!matches && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
    try {
      const [resolvedRepo, resolvedGitRoot] = await Promise.all([
        realpath(repo.path),
        realpath(gitRoot)
      ])
      matches = areWorktreePathsEqual(resolvedRepo, resolvedGitRoot)
    } catch {
      matches = false
    }
  }
  if (!matches) {
    return worktrees
  }
  return dedupeWorktreesByPath(
    worktrees.map((worktree) =>
      areWorktreePathsEqual(worktree.path, gitRoot) ? { ...worktree, path: repo.path } : worktree
    )
  )
}

function needsDiscoveryBackfill(
  meta: WorktreeMeta | undefined,
  ownership: HostSetupOwnershipMeta
): boolean {
  if (!meta || !meta.instanceId) {
    return true
  }
  const sameSetup =
    meta.projectHostSetupId === undefined ||
    meta.projectHostSetupId === ownership.projectHostSetupId
  if (sameSetup && meta.projectId !== ownership.projectId) {
    return true
  }
  if (sameSetup && meta.hostId === undefined && ownership.hostId !== undefined) {
    return true
  }
  return meta.projectHostSetupId === undefined && ownership.projectHostSetupId !== undefined
}

export function handleWorktreeCatalogProjectionRequest(
  request: WorktreeCatalogWorkerRequest,
  send: (message: WorktreeCatalogWorkerResponse) => void
): boolean {
  if (request.type === 'listing:buildDetectedGit') {
    const { repo, settings, gitWorktrees, metaById, hostSetupOwnership } = request
    void preserveFolderUpgradeWorktreePathAsync(repo, gitWorktrees)
      .then((preserved) => {
        const knownOrcaLayouts = buildKnownOrcaWorkspaceLayouts(settings, repo)
        const isLegacyRepoForVisibility = isLegacyRepoForExternalWorktreeVisibility(repo)
        const liveWorktrees = collapsePathEqualWorktreeRows(
          repo,
          preserved.filter((gitWorktree) => !gitWorktree.prunable || !!gitWorktree.removalError),
          (worktreeId) => metaById[worktreeId] !== undefined
        )
        const visibilityPaths: string[] = [repo.path]
        for (let i = 0; i < liveWorktrees.length; i += 1) {
          visibilityPaths.push(liveWorktrees[i].path)
        }
        const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
          visibilityPaths,
          resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
          resolveConfiguredWorktreeBasePaths(repo)
        )
        const backfillNeededIds: string[] = []
        const detected = liveWorktrees.map((gitWorktree) => {
          const worktreeId = composeWorktreeId(repo.id, gitWorktree.path)
          const meta = metaById[worktreeId]
          const worktree = mergeWorktree(repo.id, gitWorktree, meta, repo.displayName)
          const row = toDetectedWorktree({
            repo,
            worktree,
            meta,
            settings,
            knownOrcaLayouts,
            isLegacyRepoForVisibility,
            worktreeVisibilitySourceMatcher
          })
          if (row.visible && needsDiscoveryBackfill(meta, hostSetupOwnership)) {
            backfillNeededIds.push(worktreeId)
          }
          return row
        })
        send({
          type: 'listing:buildDetectedGitResult',
          reqId: request.reqId,
          detected,
          backfillNeededIds
        })
      })
      .catch((error) => {
        send({
          type: 'listing:buildDetectedGitError',
          reqId: request.reqId,
          message: error instanceof Error ? error.message : String(error)
        })
      })
    return true
  }
  if (request.type === 'listing:projectResolvedRows') {
    try {
      const rowsByRepoIndex: RepoWorktreeRow[][] = request.repos.map(
        ({ repo, expectedHostId, worktrees, metaById }) =>
          worktrees.map((gitWorktree): RepoWorktreeRow => {
            const worktreeId = composeWorktreeId(repo.id, gitWorktree.path)
            const meta = metaById[worktreeId]
            return {
              ...mergeWorktree(repo.id, gitWorktree, meta, repo.displayName),
              hostId: meta?.hostId ?? expectedHostId,
              parentWorktreeId: null,
              childWorktreeIds: [],
              lineage: null,
              git: {
                path: gitWorktree.path,
                head: gitWorktree.head,
                branch: gitWorktree.branch,
                isBare: gitWorktree.isBare,
                isMainWorktree: gitWorktree.isMainWorktree
              }
            }
          })
      )
      send({
        type: 'listing:projectResolvedRowsResult',
        reqId: request.reqId,
        rowsByRepoIndex
      })
    } catch (error) {
      send({
        type: 'listing:projectResolvedRowsError',
        reqId: request.reqId,
        message: error instanceof Error ? error.message : String(error)
      })
    }
    return true
  }
  return false
}
