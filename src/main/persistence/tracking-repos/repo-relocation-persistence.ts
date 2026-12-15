import { composeWorktreeId, splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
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
import {
  migrateWorktreeMetadataLocator,
  pruneUnreferencedWorktreeIdentityMeta
} from '../loading-store/worktree-metadata/worktree-identity-metadata'
import { mergeWorktreeMetaForWrite } from '../loading-store/worktree-metadata/worktree-meta-write-normalization'
import { ownsRawIdBucket } from '../loading-store/workspace-lineage/metadata-lineage-operations'
import { mergeRelocationMetadata } from './repo-relocation-metadata'
import { relocationSessionPaths } from './repo-relocation-session-paths'
import { getAutomationRunRepoId } from '../../../shared/automations/history/automation-run-identity'
import {
  migrateWorktreeIdentity,
  migrateSharedWorktreeSessions
} from './worktree-identity-migration'

export type RepoRelocationPersistenceOptions = {
  physicalRoot?: string
  gitRemoteIdentity?: Repo['gitRemoteIdentity']
}

function rebaseRepoPaths(
  repo: Repo,
  rebase: (value: string) => string,
  worktreeIds: ReadonlyMap<string, string>,
  options?: RepoRelocationPersistenceOptions
): void {
  if (repo.folderUpgradeGitRootPath) {
    repo.folderUpgradeGitRootPath = rebase(repo.folderUpgradeGitRootPath)
  }
  const relocatedWorktree = (path: string): string => {
    const destination = worktreeIds.get(composeWorktreeId(repo.id, path))
    return destination ? (splitWorktreeIdForFilesystem(destination)?.worktreePath ?? path) : path
  }
  if (repo.externalWorktreeInboxBaselinePaths) {
    repo.externalWorktreeInboxBaselinePaths =
      repo.externalWorktreeInboxBaselinePaths.map(relocatedWorktree)
  }
  if (repo.importedExternalWorktreePaths) {
    repo.importedExternalWorktreePaths = repo.importedExternalWorktreePaths.map(relocatedWorktree)
  }
  if (repo.customWorktreeVisibilitySources) {
    repo.customWorktreeVisibilitySources = repo.customWorktreeVisibilitySources.map((source) =>
      source.rootPath ? { ...source, rootPath: rebase(source.rootPath) } : source
    )
  }
  if (repo.worktreeBasePath && isAbsolute(repo.worktreeBasePath)) {
    repo.worktreeBasePath = rebase(repo.worktreeBasePath)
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
  newWorktreeId: string,
  hostId: ExecutionHostId
): void {
  const alias = composeWorktreeHostIdentity(hostId, newWorktreeId)
  const key = state.worktreeIdentityAliases?.[alias]?.[0]
  const meta = key ? state.worktreeMetaByIdentity?.[key] : undefined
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
  if (state.worktreeMeta[newWorktreeId] === meta) {
    state.worktreeMeta[newWorktreeId] = updated
  }
  if (key && state.worktreeMetaByIdentity) {
    state.worktreeMetaByIdentity[key] = updated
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
  const paths = relocationSessionPaths(oldPath, newPath, options?.physicalRoot)
  repo.path = newPath
  rebaseRepoPaths(repo, paths.path, worktreeIds, options)
  const retired = new Set<string>()
  let identityMigrated = false
  for (const [oldWorktreeId, newWorktreeId] of worktreeIds) {
    if (oldWorktreeId === newWorktreeId) {
      continue
    }
    mergeRelocationMetadata(state, oldWorktreeId, newWorktreeId, hostId, retired)
    const owns = (id: string) => ownsRawIdBucket(state, hostWorktreeTarget({ id, hostId }))
    const legacyChanged =
      owns(oldWorktreeId) && owns(newWorktreeId)
        ? migrateWorktreeIdentity(state, oldWorktreeId, newWorktreeId, true, hostId, paths)
        : migrateSharedWorktreeSessions(state, oldWorktreeId, newWorktreeId, hostId, paths)
    // Frontmatter keys span the whole partition, including nested worktrees.
    paths.skipFrontmatter = true
    const canonicalChanged = migrateWorktreeMetadataLocator(
      state,
      oldWorktreeId,
      newWorktreeId,
      hostId
    )
    if (legacyChanged || canonicalChanged) {
      identityMigrated = true
    }
    rebaseWorktreeDiffComments(state, oldWorktreeId, newWorktreeId, hostId)
  }

  if (retired.size) {
    pruneUnreferencedWorktreeIdentityMeta(state, retired)
    identityMigrated = true
  }

  // An empty alias must not create placeholder metadata before its physical sibling moves.
  for (const [from, to] of worktreeIds) {
    if (from !== to && ensurePriorWorktreeId(state, from, to, hostId)) {
      identityMigrated = true
    }
  }

  if (Array.isArray(state.automations)) {
    const unambiguous = state.repos.filter((row) => row.id === repo.id).length === 1
    state.automations = state.automations.map((automation) => {
      const context = automation.runContext
      if (
        automation.executionTargetType === 'ssh' ||
        getAutomationRunRepoId(automation) !== repo.id ||
        (context ? context.hostId !== hostId : !unambiguous)
      ) {
        return automation
      }
      const workspaceId = automation.workspaceId && worktreeIds.get(automation.workspaceId)
      return {
        ...automation,
        ...(workspaceId ? { workspaceId } : {}),
        ...(context ? { runContext: { ...context, path: newPath } } : {})
      }
    })
  }

  return identityMigrated
}
