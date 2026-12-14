import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  composeWorktreeHostIdentity,
  hostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'
import { canonicalWorktreeIdentity } from '../../../shared/worktree/identity'
import type { Repo } from '../../../shared/repository/repo-types'
import { migrateWorktreeMetadataLocator } from '../loading-store/worktree-metadata/worktree-identity-metadata'
import { mergeWorktreeMetaForWrite } from '../loading-store/worktree-metadata/worktree-meta-write-normalization'
import { ownsRawIdBucket } from '../loading-store/workspace-lineage/metadata-lineage-operations'
import { rebaseIfInside, rebaseRelocatedSessionPaths } from './repo-relocation-session-paths'
import { migrateWorktreeIdentity } from './worktree-identity-migration'

export type RepoRelocationPersistenceOptions = {
  gitRemoteIdentity?: Repo['gitRemoteIdentity']
}

function rebaseRepoPaths(
  repo: Repo,
  oldPath: string,
  newPath: string,
  options?: RepoRelocationPersistenceOptions
): void {
  repo.path = newPath
  if (repo.folderUpgradeGitRootPath) {
    repo.folderUpgradeGitRootPath = rebaseIfInside(repo.folderUpgradeGitRootPath, oldPath, newPath)
  }
  if (repo.externalWorktreeInboxBaselinePaths) {
    repo.externalWorktreeInboxBaselinePaths = repo.externalWorktreeInboxBaselinePaths.map((p) =>
      rebaseIfInside(p, oldPath, newPath)
    )
  }
  if (repo.importedExternalWorktreePaths) {
    repo.importedExternalWorktreePaths = repo.importedExternalWorktreePaths.map((p) =>
      rebaseIfInside(p, oldPath, newPath)
    )
  }
  if (repo.customWorktreeVisibilitySources) {
    repo.customWorktreeVisibilitySources = repo.customWorktreeVisibilitySources.map((source) =>
      source.rootPath
        ? { ...source, rootPath: rebaseIfInside(source.rootPath, oldPath, newPath) }
        : source
    )
  }
  if (repo.worktreeBasePath && isAbsolute(repo.worktreeBasePath)) {
    repo.worktreeBasePath = rebaseIfInside(repo.worktreeBasePath, oldPath, newPath)
  }
  if (options && 'gitRemoteIdentity' in options) {
    if (options.gitRemoteIdentity) {
      repo.gitRemoteIdentity = options.gitRemoteIdentity
    } else {
      delete repo.gitRemoteIdentity
    }
  }
}

function ensurePriorWorktreeId(
  state: PersistedState,
  oldWorktreeId: string,
  newWorktreeId: string,
  hostId: ExecutionHostId
): boolean {
  const alias = composeWorktreeHostIdentity(hostId, newWorktreeId)
  const existingIdentityKey = state.worktreeIdentityAliases?.[alias]?.[0]
  const existingIdentityMeta = existingIdentityKey
    ? state.worktreeMetaByIdentity?.[existingIdentityKey]
    : undefined
  const ownsRawBucket = ownsRawIdBucket(state, hostWorktreeTarget({ id: newWorktreeId, hostId }))
  const existingLegacy = ownsRawBucket ? state.worktreeMeta[newWorktreeId] : undefined
  const existing = existingIdentityMeta ?? existingLegacy
  if (existing?.priorWorktreeIds?.includes(oldWorktreeId)) {
    return false
  }
  const instanceId = existing?.instanceId ?? randomUUID()
  const identityKey =
    existingIdentityKey ??
    canonicalWorktreeIdentity({ worktreeId: newWorktreeId, executionHostId: hostId, instanceId })
  const merged = mergeWorktreeMetaForWrite(
    existing,
    { priorWorktreeIds: [...new Set([...(existing?.priorWorktreeIds ?? []), oldWorktreeId])] },
    { instanceId, hostId }
  )
  state.worktreeMetaByIdentity ??= {}
  state.worktreeIdentityAliases ??= {}
  state.worktreeMetaByIdentity[identityKey] = merged
  state.worktreeIdentityAliases[alias] = [identityKey]
  if (ownsRawBucket) {
    state.worktreeMeta[newWorktreeId] = merged
  }
  return true
}

function rebaseWorktreeDiffComments(
  state: PersistedState,
  oldWorktreeId: string,
  newWorktreeId: string
): void {
  const meta = state.worktreeMeta[newWorktreeId]
  if (!meta?.diffComments?.some((comment) => comment.worktreeId === oldWorktreeId)) {
    return
  }
  // Replace the row by reference so memoized saves detect the change.
  const updated = {
    ...meta,
    diffComments: meta.diffComments.map((comment) =>
      comment.worktreeId === oldWorktreeId ? { ...comment, worktreeId: newWorktreeId } : comment
    )
  }
  state.worktreeMeta[newWorktreeId] = updated
  for (const [key, entry] of Object.entries(state.worktreeMetaByIdentity ?? {})) {
    if (entry === meta) {
      state.worktreeMetaByIdentity![key] = updated
    }
  }
}

export function applyRepoRelocationToState(
  state: PersistedState,
  repo: Repo,
  oldPath: string,
  newPath: string,
  worktreeIds: ReadonlyMap<string, string>,
  options?: RepoRelocationPersistenceOptions
): boolean {
  const hostId = getRepoExecutionHostId(repo)
  rebaseRepoPaths(repo, oldPath, newPath, options)

  let identityMigrated = false
  for (const [oldWorktreeId, newWorktreeId] of worktreeIds) {
    if (oldWorktreeId === newWorktreeId) {
      continue
    }
    const legacyChanged =
      ownsRawIdBucket(state, hostWorktreeTarget({ id: oldWorktreeId, hostId })) &&
      migrateWorktreeIdentity(state, oldWorktreeId, newWorktreeId, false)
    const canonicalChanged = migrateWorktreeMetadataLocator(
      state,
      oldWorktreeId,
      newWorktreeId,
      hostId
    )
    const priorAdded = ensurePriorWorktreeId(state, oldWorktreeId, newWorktreeId, hostId)
    if (legacyChanged || canonicalChanged || priorAdded) {
      identityMigrated = true
    }
    rebaseWorktreeDiffComments(state, oldWorktreeId, newWorktreeId)
  }

  if (worktreeIds.size > 0) {
    if (state.workspaceSession) {
      state.workspaceSession = rebaseRelocatedSessionPaths(
        state.workspaceSession,
        worktreeIds,
        oldPath,
        newPath
      )
    }
    if (state.workspaceSessionsByHostId) {
      for (const [partition, session] of Object.entries(state.workspaceSessionsByHostId)) {
        if (session) {
          state.workspaceSessionsByHostId[partition] = rebaseRelocatedSessionPaths(
            session,
            worktreeIds,
            oldPath,
            newPath
          )
        }
      }
    }
    if (Array.isArray(state.automations)) {
      state.automations = state.automations.map((automation) => {
        const nextWorkspaceId = automation.workspaceId
          ? worktreeIds.get(automation.workspaceId)
          : undefined
        return nextWorkspaceId ? { ...automation, workspaceId: nextWorkspaceId } : automation
      })
    }
  }

  return identityMigrated
}
