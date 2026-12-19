import { isDeepStrictEqual } from 'node:util'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { isGitRepoKind } from '../../../shared/repository/repo-kind'
import {
  composeWorktreeId,
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  splitWorktreeId
} from '../../../shared/worktree/id'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForRepo,
  readWorktreeMetaForRepo,
  type HostQualifiedWorktreeMetaStore
} from '../../persistence/host-qualified-worktree-meta'
import { mergeWorktreeMetaForWrite } from '../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { Store } from '../../persistence/loading-store/store'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { getLegacySeparateGitDirMainPath } from '../../git/worktrees/catalog/worktree-list-reader'

export type SeparateGitDirAdoptStore = HostQualifiedWorktreeMetaStore & {
  adoptWorktreeIdentity?: Store['adoptWorktreeIdentity']
  setWorktreeMeta?: Store['setWorktreeMeta']
  getWorkspaceSession?: Store['getWorkspaceSession']
}

// Bookkeeping fields discovery writes onto a checkout without user name, comment, or links.
const DISCOVERY_BACKFILL_FIELDS = new Set([
  'lastActivityAt',
  'isUnread',
  'priorWorktreeIds',
  'instanceId',
  'hostId',
  'projectId',
  'projectHostSetupId',
  'sortOrder'
])

const checkedByStore = new WeakMap<SeparateGitDirAdoptStore, Set<string>>()
let metaDefaults: Readonly<Record<string, unknown>> | undefined

function isDiscoveryOnlyMeta(meta: Partial<WorktreeMeta>): boolean {
  metaDefaults ??= mergeWorktreeMetaForWrite(undefined, {})
  const fresh = metaDefaults
  return Object.entries(meta).every(
    ([field, value]) =>
      DISCOVERY_BACKFILL_FIELDS.has(field) ||
      value === undefined ||
      isDeepStrictEqual(value, fresh[field])
  )
}

function getRepoSessions(store: SeparateGitDirAdoptStore, repo: Repo): WorkspaceSessionState[] {
  const hostId = getRepoExecutionHostId(repo)
  const rawSessions = [store.getWorkspaceSession?.()]
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    rawSessions.push(store.getWorkspaceSession?.(hostId))
  }
  return rawSessions.filter((session) => session !== undefined)
}

function hasRealSessionStateForWorktree(
  sessions: readonly WorkspaceSessionState[],
  worktreeId: string
): boolean {
  const workspaceKey = `worktree:${worktreeId}`
  return sessions.some(
    (session) =>
      (session.tabsByWorktree?.[worktreeId]?.length ?? 0) > 0 ||
      (session.unifiedTabs?.[worktreeId]?.length ?? 0) > 0 ||
      (session.tabGroups?.[worktreeId]?.length ?? 0) > 0 ||
      session.tabGroupLayouts?.[worktreeId] !== undefined ||
      (session.browserTabsByWorktree?.[worktreeId]?.length ?? 0) > 0 ||
      (session.openFilesByWorktree?.[worktreeId]?.length ?? 0) > 0 ||
      session.activeWorktreeId === worktreeId ||
      session.activeWorkspaceKey === workspaceKey
  )
}

function collectSessionWorktreeIdsForRepo(
  sessions: readonly WorkspaceSessionState[],
  repo: Repo
): ReadonlySet<string> {
  const prefix = composeWorktreeId(repo.id, '')
  const worktreeKeyPrefix = `worktree:${prefix}`
  const ids = new Set<string>()
  const addId = (id: string): void => {
    if (id.startsWith(prefix)) {
      ids.add(id)
    } else if (id.startsWith(worktreeKeyPrefix)) {
      ids.add(id.slice('worktree:'.length))
    }
  }
  for (const session of sessions) {
    for (const record of [
      session.tabsByWorktree,
      session.unifiedTabs,
      session.tabGroups,
      session.browserTabsByWorktree,
      session.openFilesByWorktree
    ]) {
      for (const [id, list] of Object.entries(record ?? {})) {
        if (Array.isArray(list) && list.length > 0) {
          addId(id)
        }
      }
    }
    for (const record of [
      session.tabGroupLayouts,
      session.activeGroupIdByWorktree,
      session.activeTabIdByWorktree,
      session.activeTabTypeByWorktree,
      session.activeBrowserTabIdByWorktree,
      session.activeFileIdByWorktree
    ]) {
      for (const [id, value] of Object.entries(record ?? {})) {
        if (value !== undefined && value !== null) {
          addId(id)
        }
      }
    }
    if (session.activeWorktreeId) {
      addId(session.activeWorktreeId)
    }
    if (session.activeWorkspaceKey) {
      addId(session.activeWorkspaceKey)
    }
  }
  return ids
}

/**
 * Pure in-memory pre-filter: true only when `repo` has a stored metadata or session ID whose path
 * differs from `repo.path`, so ordinary single-checkout and already-migrated repos do zero disk I/O.
 */
export function hasForeignWorktreeIdForRepo(store: SeparateGitDirAdoptStore, repo: Repo): boolean {
  const sessions = getRepoSessions(store, repo)
  const allMeta = readAllWorktreeMetaForRepo(store, repo)
  const candidateIds = new Set([
    ...Object.keys(allMeta),
    ...collectSessionWorktreeIdsForRepo(sessions, repo)
  ])
  for (const id of candidateIds) {
    if (id.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)) {
      continue
    }
    const parsed = splitWorktreeId(id)
    if (!parsed || parsed.repoId !== repo.id) {
      continue
    }
    if (
      !areWorktreePathsEqual(parsed.worktreePath, repo.path) &&
      (!repo.folderUpgradeGitRootPath ||
        !areWorktreePathsEqual(parsed.worktreePath, repo.folderUpgradeGitRootPath))
    ) {
      return true
    }
  }
  return false
}

/**
 * Re-key saved metadata, identity aliases, sessions, and layouts from a legacy `--separate-git-dir`
 * `<store>` ID to the normalized `<checkout>` ID without clobbering existing state on `<checkout>`.
 */
export function adoptSeparateGitDirMainWorktreePair(
  store: SeparateGitDirAdoptStore,
  repo: Repo,
  legacyStorePath: string,
  checkoutPath: string,
  moved?: Map<string, string>
): boolean {
  if (
    !store.adoptWorktreeIdentity ||
    !isGitRepoKind(repo) ||
    areWorktreePathsEqual(legacyStorePath, checkoutPath)
  ) {
    return false
  }
  const targetId = composeWorktreeId(repo.id, checkoutPath)
  const sessions = getRepoSessions(store, repo)
  const allMeta = readAllWorktreeMetaForRepo(store, repo)
  const candidateIds = new Set([
    ...Object.keys(allMeta),
    ...collectSessionWorktreeIdsForRepo(sessions, repo)
  ])
  const staleIds = [...candidateIds].filter((id) => {
    if (id === targetId || id.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)) {
      return false
    }
    const parsed = splitWorktreeId(id)
    return parsed?.repoId === repo.id && areWorktreePathsEqual(parsed.worktreePath, legacyStorePath)
  })
  if (staleIds.length === 0) {
    return false
  }
  let adopted = false
  for (const staleId of staleIds) {
    const staleRow = allMeta[staleId]
    const kept = readWorktreeMetaForRepo(store, targetId, repo)
    if (kept !== undefined && !isDiscoveryOnlyMeta(kept)) {
      continue
    }
    if (hasRealSessionStateForWorktree(getRepoSessions(store, repo), targetId)) {
      continue
    }
    const staleTarget = hostWorktreeTargetForRepo(staleId, repo)
    // Destination holds at most discovery backfill and passive non-tab session stamps (e.g. visit/default flags).
    if (
      store.adoptWorktreeIdentity(staleTarget, targetId, {
        replaceDestinationMeta: kept !== undefined,
        mergeDestination: true
      })
    ) {
      const migratedMeta = readWorktreeMetaForRepo(store, targetId, repo)
      const existingPrior = migratedMeta?.priorWorktreeIds ?? []
      const mergedPrior = [
        ...new Set([...(kept?.priorWorktreeIds ?? []), ...existingPrior, staleId])
      ]
      const preservedBackfill: Partial<WorktreeMeta> =
        staleRow === undefined && kept
          ? {
              ...(kept.instanceId ? { instanceId: kept.instanceId } : {}),
              ...(kept.sortOrder !== undefined ? { sortOrder: kept.sortOrder } : {}),
              ...(kept.projectId ? { projectId: kept.projectId } : {}),
              ...(kept.projectHostSetupId ? { projectHostSetupId: kept.projectHostSetupId } : {}),
              ...(kept.lastActivityAt !== undefined ? { lastActivityAt: kept.lastActivityAt } : {})
            }
          : {}
      const needsPriorUpdate =
        mergedPrior.length !== existingPrior.length ||
        mergedPrior.some((id, index) => existingPrior[index] !== id)
      const hasBackfill = Object.keys(preservedBackfill).length > 0
      if (store.setWorktreeMeta && (needsPriorUpdate || hasBackfill)) {
        store.setWorktreeMeta(hostWorktreeTargetForRepo(targetId, repo), {
          ...preservedBackfill,
          ...(needsPriorUpdate ? { priorWorktreeIds: mergedPrior } : {})
        })
      }
      adopted = true
      moved?.set(staleId, targetId)
    }
  }
  return adopted
}

/** Listing-time one-time migration for `--separate-git-dir <store>/.git` repos (including WSL/runtime). */
export function adoptSeparateGitDirWorktreeMeta(
  store: SeparateGitDirAdoptStore,
  repo: Repo,
  gitWorktrees: readonly (Pick<GitWorktreeInfo, 'path'> &
    Partial<Pick<GitWorktreeInfo, 'isMainWorktree'>>)[],
  markChecked = true
): boolean {
  if (
    !store.adoptWorktreeIdentity ||
    !isGitRepoKind(repo) ||
    getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
    gitWorktrees.length === 0
  ) {
    return false
  }
  let checked = checkedByStore.get(store)
  if (!checked) {
    checked = new Set()
    checkedByStore.set(store, checked)
  }
  if (checked.has(repo.id)) {
    return false
  }
  let adopted = false
  for (const worktree of gitWorktrees) {
    if (worktree.isMainWorktree === false) {
      continue
    }
    const legacyStorePath =
      getLegacySeparateGitDirMainPath(worktree.path) ??
      (repo.folderUpgradeGitRootPath && areWorktreePathsEqual(worktree.path, repo.path)
        ? getLegacySeparateGitDirMainPath(repo.folderUpgradeGitRootPath)
        : undefined)
    if (legacyStorePath) {
      adopted =
        adoptSeparateGitDirMainWorktreePair(store, repo, legacyStorePath, worktree.path) || adopted
      break
    }
  }
  if (markChecked) {
    checked.add(repo.id)
  }
  return adopted
}
