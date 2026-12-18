import { randomUUID } from 'node:crypto'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorkspaceLineage, WorktreeLineage } from '../../../shared/worktree/lineage-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  isWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../shared/worktree/id'
import { worktreeRetentionPathComparisonKey } from './worktree-retention-path-comparison'
import type { Store } from '../../persistence/loading-store/store'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { isLocalWorktreeScanGenerationCurrent } from './local-worktree-scan-generation'
import {
  adoptSeparateGitDirWorktreeMeta,
  type SeparateGitDirAdoptStore
} from './separate-git-dir-worktree-meta'

type WorktreeLineagePruningStore = Pick<Store, 'getRepos' | 'getWorktreeMeta' | 'setWorktreeMeta'> &
  Partial<
    Pick<
      Store,
      | 'getAllWorktreeMeta'
      | 'getWorktreeMetaForHost'
      | 'getAllWorktreeMetaForHost'
      | 'adoptWorktreeIdentity'
      | 'getWorkspaceSession'
      | 'getAllWorktreeLineage'
      | 'getAllWorkspaceLineage'
      | 'getAllCrossStoreWorkspaceLineage'
      | 'removeWorktreeLineage'
    >
  >

function isAdoptStore(
  store: WorktreeLineagePruningStore
): store is WorktreeLineagePruningStore & SeparateGitDirAdoptStore {
  return typeof store.getAllWorktreeMeta === 'function'
}

function worktreeIdBelongsToRepo(worktreeId: string, repoPrefix: string): boolean {
  return worktreeId.startsWith(repoPrefix)
}

function workspaceKeyBelongsToRepo(workspaceKey: string, repoPrefix: string): boolean {
  const scope = parseWorkspaceKey(workspaceKey)
  return scope?.type === 'worktree' && worktreeIdBelongsToRepo(scope.worktreeId, repoPrefix)
}

function hasStoredRepoLineage(
  repoPrefix: string,
  worktreeLineage: Readonly<Record<string, WorktreeLineage>>,
  workspaceLineage: Readonly<Record<string, WorkspaceLineage>>,
  crossStoreChildKeys: readonly string[]
): boolean {
  for (const childKey of crossStoreChildKeys) {
    if (workspaceKeyBelongsToRepo(childKey, repoPrefix)) {
      return true
    }
  }
  for (const childId in worktreeLineage) {
    if (!Object.hasOwn(worktreeLineage, childId)) {
      continue
    }
    if (
      worktreeIdBelongsToRepo(childId, repoPrefix) ||
      worktreeIdBelongsToRepo(worktreeLineage[childId].parentWorktreeId, repoPrefix)
    ) {
      return true
    }
  }
  for (const key in workspaceLineage) {
    if (!Object.hasOwn(workspaceLineage, key)) {
      continue
    }
    const lineage = workspaceLineage[key]
    if (
      workspaceKeyBelongsToRepo(key, repoPrefix) ||
      workspaceKeyBelongsToRepo(lineage.childWorkspaceKey, repoPrefix) ||
      workspaceKeyBelongsToRepo(lineage.parentWorkspaceKey, repoPrefix)
    ) {
      return true
    }
  }
  return false
}

export function pruneLineageForMissingRepoWorktrees(
  store: WorktreeLineagePruningStore,
  repo: Repo,
  gitWorktrees: GitWorktreeInfo[],
  options: {
    platform?: NodeJS.Platform
    preservedMetadataCandidateIds?: ReadonlySet<string>
    /** Scan-start generation; a worktree change since then may have recorded lineage these rows miss (#16654). */
    scanGeneration?: number
  } = {}
): void {
  const { platform = process.platform, preservedMetadataCandidateIds, scanGeneration } = options
  // Mid-move a scan can miss paths that still exist; lineage waits for the move to settle.
  if (
    isWslMoveRepoBlocked(repo) ||
    (scanGeneration !== undefined &&
      !isLocalWorktreeScanGenerationCurrent(repo.id, scanGeneration)) ||
    typeof store.getAllWorktreeLineage !== 'function' ||
    typeof store.removeWorktreeLineage !== 'function'
  ) {
    return
  }
  if (isAdoptStore(store)) {
    adoptSeparateGitDirWorktreeMeta(store, repo, gitWorktrees)
  }
  const worktreeLineage = store.getAllWorktreeLineage()
  const workspaceLineage = store.getAllWorkspaceLineage?.() ?? {}
  const crossStoreChildKeys = Object.keys(store.getAllCrossStoreWorkspaceLineage?.() ?? {})
  const repoPrefix = `${repo.id}::`
  // Skip live-path indexing when this repo has no stored lineage, or when an empty scan cannot prove deletion.
  if (
    gitWorktrees.length === 0 ||
    !hasStoredRepoLineage(repoPrefix, worktreeLineage, workspaceLineage, crossStoreChildKeys)
  ) {
    return
  }
  const liveIds = new Set<string>()
  for (const worktree of gitWorktrees) {
    liveIds.add(`${repo.id}::${worktree.path}`)
  }
  let livePathKeys: Set<string> | undefined
  const isLive = (worktreeId: string): boolean => {
    if (
      liveIds.has(worktreeId) ||
      preservedMetadataCandidateIds?.has(worktreeId) ||
      store.getWorktreeMeta(worktreeId)?.archivedCheckout
    ) {
      return true
    }
    const worktreePath = splitWorktreeId(worktreeId)?.worktreePath
    if (!worktreePath) {
      return false
    }
    if (!livePathKeys) {
      livePathKeys = new Set<string>([worktreeRetentionPathComparisonKey(repo.path, platform)])
      for (const worktree of gitWorktrees) {
        livePathKeys.add(worktreeRetentionPathComparisonKey(worktree.path, platform))
      }
    }
    return livePathKeys.has(worktreeRetentionPathComparisonKey(worktreePath, platform))
  }
  const expectedHostId = getRepoExecutionHostId(repo)
  const repoOwners = store.getRepos().filter((candidate) => candidate.id === repo.id)
  const canMutateWorktree = (worktreeId: string): boolean => {
    const hostId = store.getWorktreeMeta(worktreeId)?.hostId
    return hostId ? hostId === expectedHostId : repoOwners.length === 1
  }
  // removeWorktreeLineage clears the child's same-store and cross-store records alike.
  for (const childWorkspaceKey of new Set([
    ...Object.keys(workspaceLineage),
    ...crossStoreChildKeys
  ])) {
    const childScope = parseWorkspaceKey(childWorkspaceKey)
    if (
      childScope?.type === 'worktree' &&
      worktreeIdBelongsToRepo(childScope.worktreeId, repoPrefix) &&
      canMutateWorktree(childScope.worktreeId) &&
      !isLive(childScope.worktreeId) &&
      isWorkspaceKey(childWorkspaceKey)
    ) {
      store.removeWorktreeLineage(
        hostWorktreeTarget({ id: childScope.worktreeId, hostId: expectedHostId })
      )
    }
  }
  for (const [childId, lineage] of Object.entries(worktreeLineage)) {
    if (
      worktreeIdBelongsToRepo(childId, repoPrefix) &&
      canMutateWorktree(childId) &&
      !isLive(childId)
    ) {
      // Path reuse must not inherit a proven-missing checkout's lineage.
      store.removeWorktreeLineage(hostWorktreeTarget({ id: childId, hostId: expectedHostId }))
    }
    if (
      worktreeIdBelongsToRepo(lineage.parentWorktreeId, repoPrefix) &&
      canMutateWorktree(lineage.parentWorktreeId) &&
      !isLive(lineage.parentWorktreeId)
    ) {
      const parentMeta = store.getWorktreeMeta(lineage.parentWorktreeId)
      if (parentMeta?.instanceId === lineage.parentWorktreeInstanceId) {
        // Rotate once so path reuse cannot validate the missing parent's old identity.
        store.setWorktreeMeta(
          hostWorktreeTarget({ id: lineage.parentWorktreeId, hostId: expectedHostId }),
          { instanceId: randomUUID() }
        )
      }
    }
  }
}
