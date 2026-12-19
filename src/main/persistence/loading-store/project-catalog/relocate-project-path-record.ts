import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  normalizeRuntimePathForComparison,
  rebasePathInsideRoot
} from '../../../../shared/file-access/cross-platform-path'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  workspaceSessionPartitionHostId,
  workspaceSessionPartitionIdsForHost
} from '../../../../shared/workspace-session/workspace-session-partition-owner'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { bumpLocalWorktreeScanGeneration } from '../../../workspaces/catalog/local-worktree-scan-generation'
import { WORKTREE_IDENTITY_MIGRATION_DOMAINS } from '../../profile-save-domains'
import { replaceWorkspaceSessionPartitions } from '../../restoring-sessions/workspace-session-partition-replacement'
import { applyProjectHostSetupCompatibilityState } from '../../tracking-repos/project-host-compatibility'
import { findRepoRowForHostScopedWrite } from '../../tracking-repos/repo-update-operations'
import { migrateWorktreeIdentity } from '../../tracking-repos/worktree-identity-migration'
import {
  rebaseWorkspaceSessionPathsForWorktree,
  rebaseWorktreeMetaPaths
} from '../../tracking-repos/worktree-identity-path-rebase'
import { migrateWorktreeMetadataLocator } from '../worktree-metadata/worktree-identity-metadata'
import {
  assertNoRelocationCollisions,
  planRelocatedWorktreePairs,
  type RelocatedWorktreePair
} from './relocate-project-path-plan'

export type { RelocatedWorktreePair }

export const RELOCATE_PROJECT_PATH_SAVE_DOMAINS: readonly string[] = [
  'repos',
  'projects',
  'projectHostSetups',
  ...WORKTREE_IDENTITY_MIGRATION_DOMAINS
]

function clearDestinationStamp(
  state: PersistedState,
  newId: string,
  hostId: ExecutionHostId
): void {
  const alias = composeWorktreeHostIdentity(hostId, newId)
  const stampKeys = state.worktreeIdentityAliases?.[alias] ?? []
  delete state.worktreeMeta[newId]
  delete state.worktreeIdentityAliases?.[alias]
  for (const key of stampKeys) {
    delete state.worktreeMetaByIdentity?.[key]
  }
}

function rebaseMovedWorktreeMetadata(
  state: PersistedState,
  newId: string,
  hostId: ExecutionHostId,
  oldRoot: string,
  newRoot: string
): void {
  const legacy = state.worktreeMeta[newId]
  if (legacy) {
    const rebased = rebaseWorktreeMetaPaths(legacy, oldRoot, newRoot)
    if (rebased !== legacy) {
      state.worktreeMeta[newId] = rebased
      for (const [identityKey, row] of Object.entries(state.worktreeMetaByIdentity ?? {})) {
        if (row === legacy) {
          state.worktreeMetaByIdentity![identityKey] = rebased
        }
      }
    }
  }
  const alias = composeWorktreeHostIdentity(hostId, newId)
  for (const identityKey of state.worktreeIdentityAliases?.[alias] ?? []) {
    const row = state.worktreeMetaByIdentity?.[identityKey]
    if (!row) {
      continue
    }
    const rebased = rebaseWorktreeMetaPaths(row, oldRoot, newRoot)
    if (rebased !== row) {
      state.worktreeMetaByIdentity![identityKey] = rebased
    }
  }
}

function rebaseMovedSessions(
  state: PersistedState,
  { oldId, newId }: RelocatedWorktreePair,
  hostId: ExecutionHostId,
  oldRoot: string,
  newRoot: string
): void {
  const ownedHosts = new Set<ExecutionHostId>(workspaceSessionPartitionIdsForHost(hostId))
  if (ownedHosts.has(LOCAL_EXECUTION_HOST_ID) && state.workspaceSession) {
    const rebased = rebaseWorkspaceSessionPathsForWorktree(
      state.workspaceSession,
      newId,
      oldRoot,
      newRoot,
      oldId
    )
    if (rebased) {
      state.workspaceSession = rebased
    }
  }
  const partitions = replaceWorkspaceSessionPartitions(
    state.workspaceSessionsByHostId,
    (session, partitionHostId) =>
      ownedHosts.has(workspaceSessionPartitionHostId(partitionHostId))
        ? rebaseWorkspaceSessionPathsForWorktree(session, newId, oldRoot, newRoot, oldId)
        : null
  )
  if (partitions !== state.workspaceSessionsByHostId) {
    state.workspaceSessionsByHostId = partitions
  }
}

function updateProjectMemberSourcePaths(
  state: PersistedState,
  repoId: string,
  oldPath: string,
  newPath: string
): void {
  const oldComparison = normalizeRuntimePathForComparison(oldPath)
  for (const project of state.projects ?? []) {
    if (!project.members) {
      continue
    }
    for (const member of project.members) {
      if (
        member.repoId === repoId &&
        member.sourcePath &&
        normalizeRuntimePathForComparison(member.sourcePath) === oldComparison
      ) {
        member.sourcePath = newPath
      }
    }
  }
}

/** Atomically relocates a registered local project path and re-keys all its persisted workspaces. */
export function relocateProjectPathRecord(
  state: PersistedState,
  repo: Repo,
  destinationPath: string,
  scheduleSave: (domains: readonly string[]) => void
): RelocatedWorktreePair[] {
  const hostId = getRepoExecutionHostId(repo)
  const currentRepo = findRepoRowForHostScopedWrite(state.repos, repo.id, hostId)
  if (!currentRepo) {
    throw new Error(`Project not found: ${repo.id}`)
  }
  const oldPath = currentRepo.path
  if (oldPath === destinationPath) {
    return []
  }
  const rebasedUpgradeRoot = currentRepo.folderUpgradeGitRootPath
    ? (rebasePathInsideRoot(currentRepo.folderUpgradeGitRootPath, oldPath, destinationPath) ??
      currentRepo.folderUpgradeGitRootPath)
    : undefined
  const nextRepo: Repo = {
    ...currentRepo,
    path: destinationPath,
    ...(rebasedUpgradeRoot !== undefined ? { folderUpgradeGitRootPath: rebasedUpgradeRoot } : {})
  }
  const pairs = planRelocatedWorktreePairs(state, currentRepo, nextRepo, hostId)
  assertNoRelocationCollisions(state, pairs, hostId)

  currentRepo.path = destinationPath
  currentRepo.pendingChatRelocation = { fromRoot: oldPath, toRoot: destinationPath, pairs }
  if (rebasedUpgradeRoot !== undefined) {
    currentRepo.folderUpgradeGitRootPath = rebasedUpgradeRoot
  }
  updateProjectMemberSourcePaths(state, currentRepo.id, oldPath, destinationPath)

  for (const { oldId, newId } of pairs) {
    clearDestinationStamp(state, newId, hostId)
    migrateWorktreeIdentity(state, oldId, newId, false, hostId)
    migrateWorktreeMetadataLocator(state, oldId, newId, hostId)
    rebaseMovedWorktreeMetadata(state, newId, hostId, oldPath, destinationPath)
    rebaseMovedSessions(state, { oldId, newId }, hostId, oldPath, destinationPath)
  }

  applyProjectHostSetupCompatibilityState(state, state.repos)
  bumpLocalWorktreeScanGeneration(currentRepo.id)
  scheduleSave(RELOCATE_PROJECT_PATH_SAVE_DOMAINS)
  return pairs
}
