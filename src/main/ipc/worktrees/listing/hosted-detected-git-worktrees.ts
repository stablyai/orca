import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { DetectedWorktree, GitWorktreeInfo } from '../../../../shared/worktree/types'
import { composeWorktreeId } from '../../../../shared/worktree/id'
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
import { adoptUnicodeVariantWorktreeMeta } from '../../../workspaces/catalog/unicode-variant-worktree-meta'
import { projectWorktreeLineageWithHostPeers } from '../../../workspaces/catalog/worktree-lineage-host-peers'
import { getRepoOwnedWorktreeMeta } from '../../../workspaces/catalog/worktree-metadata-ownership'
import {
  isWorktreeCatalogHostAvailable,
  requestDetectedGitWorktreesFromWorker
} from '../../../workspaces/catalog/worker/worktree-catalog-host-transport'
import { mergeWorktree } from '../metadata/worktree-metadata-merge'
import { resolveWorktreeMetaWithDiscoveryBackfill } from './worktree-discovery-metadata'

/** Offloads detected git worktree projection to the catalog utility host, falling back in-process on failure. */
export async function buildDetectedGitWorktreesAsync(
  store: Store,
  repo: Repo,
  gitWorktrees: GitWorktreeInfo[],
  fallback: () => DetectedWorktree[]
): Promise<DetectedWorktree[]> {
  if (!isWorktreeCatalogHostAvailable() || gitWorktrees.length === 0) {
    return fallback()
  }
  if (gitWorktrees.length > 100) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const settings = store.getSettings()
  adoptUnicodeVariantWorktreeMeta(store, repo, gitWorktrees)
  const repoOwnerCount = store.getRepos().filter((candidate) => candidate.id === repo.id).length
  let cachedAllMeta: Record<string, WorktreeMeta> | undefined
  let loadedAllMeta = false
  const readOwnedMeta = (worktreeId: string): WorktreeMeta | undefined => {
    const direct = readWorktreeMetaForRepo(store, worktreeId, repo)
    if (direct !== undefined) {
      return direct
    }
    if (!loadedAllMeta) {
      cachedAllMeta = store.getAllWorktreeMeta?.()
      loadedAllMeta = true
    }
    const legacy = cachedAllMeta === undefined ? store.getWorktreeMeta?.(worktreeId) : undefined
    return getRepoOwnedWorktreeMeta(
      repo,
      worktreeId,
      cachedAllMeta ?? (legacy ? { [worktreeId]: legacy } : {}),
      repoOwnerCount
    )
  }
  const metaById: Record<string, WorktreeMeta> = {}
  for (const gitWorktree of gitWorktrees) {
    const worktreeId = composeWorktreeId(repo.id, gitWorktree.path)
    const meta = readOwnedMeta(worktreeId)
    if (meta !== undefined) {
      metaById[worktreeId] = meta
    }
  }
  if (repo.folderUpgradeGitRootPath) {
    const rootId = composeWorktreeId(repo.id, repo.path)
    const meta = rootId in metaById ? undefined : readOwnedMeta(rootId)
    if (meta !== undefined) {
      metaById[rootId] = meta
    }
  }
  const hostSetupOwnership = getProjectHostSetupWorktreeMeta(store.getProjectHostSetups(), repo)
  try {
    const { detected, backfillNeededIds } = await requestDetectedGitWorktreesFromWorker({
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
      const worktreeVisibilitySourceMatcher = createWorktreeVisibilitySourceMatcher(
        [repo.path, ...detected.map((row) => row.path)],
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
          cachedAllMeta,
          repoOwnerCount
        )
        if (backfilledMeta !== metaById[row.id]) {
          detected[i] = toDetectedWorktree({
            repo,
            worktree: mergeWorktree(repo.id, row, backfilledMeta, repo.displayName),
            meta: backfilledMeta,
            settings,
            knownOrcaLayouts,
            isLegacyRepoForVisibility,
            worktreeVisibilitySourceMatcher
          })
        }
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
