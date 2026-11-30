import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { DetectedWorktree, GitWorktreeInfo } from '../../../../shared/worktree/types'
import { getProjectHostSetupWorktreeMeta } from '../../../../shared/project/host-setup/project-host-setup-lookup'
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
import type { Store } from '../../../persistence/loading-store/store'
import { readWorktreeMetaForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import {
  buildHostedDetectedGitWorktrees,
  isWorktreeCatalogHostAvailable
} from '../../../workspaces/catalog/worker/worktree-catalog-host-client'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { mergeWorktree } from '../metadata/worktree-metadata-merge'
import { resolveWorktreeMetaWithDiscoveryBackfill } from './worktree-discovery-metadata'

function countRepoOwners(repos: readonly Repo[], repoId: string): number {
  let count = 0
  for (const candidate of repos) {
    if (candidate.id === repoId) {
      count += 1
    }
  }
  return count
}

/** Offloads detected git worktree projection to the catalog utility host when installed. */
export async function buildDetectedGitWorktreesAsync(
  store: Store,
  repo: Repo,
  gitWorktrees: GitWorktreeInfo[],
  allMetaOverride: Record<string, WorktreeMeta> | undefined,
  fallback: () => DetectedWorktree[]
): Promise<DetectedWorktree[]> {
  if (!isWorktreeCatalogHostAvailable() || gitWorktrees.length === 0) {
    return fallback()
  }
  const settings = store.getSettings()
  const allMeta = allMetaOverride ?? store.getAllWorktreeMeta?.()
  const repoOwnerCount = countRepoOwners(store.getRepos(), repo.id)
  const metaById: Record<string, WorktreeMeta> = {}
  const readOwnedMeta = (worktreeId: string): WorktreeMeta | undefined => {
    if (allMetaOverride !== undefined) {
      return allMetaOverride[worktreeId]
    }
    const direct = readWorktreeMetaForRepo(store, worktreeId, repo)
    if (direct !== undefined) {
      return direct
    }
    const legacyMeta = allMeta === undefined ? store.getWorktreeMeta?.(worktreeId) : undefined
    const snapshot = allMeta ?? (legacyMeta ? { [worktreeId]: legacyMeta } : {})
    return getRepoOwnedWorktreeMeta(repo, worktreeId, snapshot, repoOwnerCount)
  }
  // Break post-scan hygiene and worker-IPC serialization across ticks on large repos so neither forms a long block.
  if (gitWorktrees.length > 100) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  for (let i = 0; i < gitWorktrees.length; i += 1) {
    const worktreeId = composeWorktreeId(repo.id, gitWorktrees[i].path)
    const meta = readOwnedMeta(worktreeId)
    if (meta !== undefined) {
      metaById[worktreeId] = meta
    }
  }
  if (repo.folderUpgradeGitRootPath) {
    const rootId = composeWorktreeId(repo.id, repo.path)
    if (!(rootId in metaById)) {
      const meta = readOwnedMeta(rootId)
      if (meta !== undefined) {
        metaById[rootId] = meta
      }
    }
  }
  const hostSetupOwnership = getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
  try {
    const { detected, backfillNeededIds } = await buildHostedDetectedGitWorktrees({
      repo,
      settings: {
        worktreeVisibilityDefaults: settings.worktreeVisibilityDefaults,
        workspaceDir: settings.workspaceDir,
        nestWorkspaces: settings.nestWorkspaces,
        workspaceDirHistory: settings.workspaceDirHistory
      },
      gitWorktrees,
      metaById,
      hostSetupOwnership
    })
    if (backfillNeededIds.length > 0) {
      const backfillSet = new Set(backfillNeededIds)
      const knownOrcaLayouts = buildKnownOrcaWorkspaceLayouts(settings, repo)
      const isLegacyRepoForVisibility = isLegacyRepoForExternalWorktreeVisibility(repo)
      const visibilityPaths: string[] = [repo.path]
      for (let i = 0; i < detected.length; i += 1) {
        visibilityPaths.push(detected[i].path)
      }
      const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
        visibilityPaths,
        resolveCustomWorktreeVisibilitySources(repo, settings.worktreeVisibilityDefaults),
        resolveConfiguredWorktreeBasePaths(repo)
      )
      for (let i = 0; i < detected.length; i += 1) {
        const row = detected[i]
        if (!backfillSet.has(row.id)) {
          continue
        }
        const backfilledMeta = resolveWorktreeMetaWithDiscoveryBackfill(
          store,
          repo,
          row.id,
          allMeta,
          repoOwnerCount
        )
        if (backfilledMeta === metaById[row.id]) {
          continue
        }
        const gitInfo: GitWorktreeInfo = {
          path: row.path,
          head: row.head,
          branch: row.branch,
          isBare: row.isBare,
          ...(row.isSparse ? { isSparse: true } : {}),
          isMainWorktree: row.isMainWorktree,
          ...(row.removalError ? { removalError: row.removalError } : {}),
          ...(row.removing ? { removing: true } : {}),
          ...(row.removalRecorded ? { removalRecorded: true } : {})
        }
        detected[i] = toDetectedWorktree({
          repo,
          worktree: mergeWorktree(repo.id, gitInfo, backfilledMeta, repo.displayName),
          meta: backfilledMeta,
          settings,
          knownOrcaLayouts,
          isLegacyRepoForVisibility,
          worktreeVisibilitySourceMatcher
        })
      }
    }
    return projectWorktreeLineageWithHostPeers(store, repo, detected)
  } catch (error) {
    console.warn(
      '[worktree-catalog] detected git listing host unavailable; falling back in-process:',
      error instanceof Error ? error.message : String(error)
    )
    return fallback()
  }
}
