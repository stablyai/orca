import { resolveConfiguredWorktreeBasePaths } from '../../../../shared/worktree/paths/configured-worktree-base-path'
import { isLegacyRepoForExternalWorktreeVisibility } from '../../../../shared/worktree/visibility/external-worktree-visibility'
import {
  buildKnownOrcaWorkspaceLayouts,
  toDetectedWorktree
} from '../../../../shared/worktree/visibility/ownership'
import {
  createWorktreeVisibilitySourceMatcher,
  resolveCustomWorktreeVisibilitySources
} from '../../../../shared/worktree/visibility/visibility-sources'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import type { RepoWorktreeRow } from '../../../runtime/workspaces/catalog/repo-worktree-row-resolution'
import { preserveFolderUpgradeWorktreePath } from '../folder-upgrade-worktree-path'
import { collapsePathEqualWorktreeRows } from '../path-equal-worktree-rows'
import type {
  HostSetupOwnershipMeta,
  WorktreeCatalogWorkerRequest,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'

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
    try {
      const { repo, settings, gitWorktrees, metaById, hostSetupOwnership } = request
      const knownOrcaLayouts = buildKnownOrcaWorkspaceLayouts(settings, repo)
      const isLegacyRepoForVisibility = isLegacyRepoForExternalWorktreeVisibility(repo)
      const liveWorktrees = collapsePathEqualWorktreeRows(
        repo,
        preserveFolderUpgradeWorktreePath(repo, gitWorktrees).filter(
          (gitWorktree) => !gitWorktree.prunable || !!gitWorktree.removalError
        ),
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
        const worktreeId = `${repo.id}::${gitWorktree.path}`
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
    } catch (error) {
      send({
        type: 'listing:buildDetectedGitError',
        reqId: request.reqId,
        message: error instanceof Error ? error.message : String(error)
      })
    }
    return true
  }
  if (request.type === 'listing:projectResolvedRows') {
    try {
      const rowsByRepoIndex: RepoWorktreeRow[][] = request.repos.map(
        ({ repo, expectedHostId, worktrees, metaById }) =>
          worktrees.map((gitWorktree): RepoWorktreeRow => {
            const worktreeId = `${repo.id}::${gitWorktree.path}`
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
