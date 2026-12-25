// Main and renderer must share workspace validity or load will resurrect layouts one side discarded.

import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../../shared/workspace-session/teammate-homes-session-partition'
import { isWorktreeCatalogVersionBefore } from '../../../shared/worktree/catalog/catalog-version'
import {
  buildValidWorktreeIdsForSessionHydration,
  collectPersistedWorktreeIdsForSessionHydration
} from '../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import { getRepoIdFromWorktreeId, repoCatalogCoversWorktree } from '../../../shared/worktree/id'
import { getRepoKind } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'
import type { DetectedWorktreeListResult } from '../../../shared/worktree/types'
import { getLocalWorktreeCatalogVersion } from '../../workspaces/catalog/local-worktree-scan-generation'
import { forgetWorkspacesRemovedInOrca } from '../../workspaces/removal/workspaces-removed-in-orca'
import {
  holdsOnlyMissingWorkspaceTexts,
  keepsTextsWhenMissing
} from './missing-workspace-unsaved-texts'
import type { WorkspaceSessionOwnerRemovalOptions } from './session-owner-fields'
import { loadValidRepoIds } from './valid-load-repo-ids'

type WorkspaceValidityCatalog = Parameters<typeof buildValidWorktreeIdsForSessionHydration>[0]

type PurgeStore = {
  getRepos(): readonly (Pick<Repo, 'id' | 'kind'> &
    Partial<Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>>)[]
  getWorkspaceSession(hostId?: string | null): WorkspaceSessionState
  getAllWorkspaceSessionPartitionIds(): WorkspaceSessionPartitionId[]
  parts: {
    sessions: {
      removeWorkspaceSessionStateForWorktrees(
        targets: readonly HostWorktreeTarget[],
        options?: WorkspaceSessionOwnerRemovalOptions
      ): void
    }
  }
}

const ownedByPairedHost = (hostId: string | null | undefined): boolean =>
  parseExecutionHostId(hostId)?.kind === 'runtime'

const persistedKeysByRepoCache = new WeakMap<WorkspaceSessionState, Map<string, string[]>>()

function persistedKeysByRepoId(session: WorkspaceSessionState): Map<string, string[]> {
  let byRepo = persistedKeysByRepoCache.get(session)
  if (byRepo) {
    return byRepo
  }
  byRepo = new Map()
  for (const key of collectPersistedWorktreeIdsForSessionHydration(session)) {
    if (key === FLOATING_TERMINAL_WORKTREE_ID || parseWorkspaceKey(key)?.type === 'folder') {
      continue
    }
    const repoId = getRepoIdFromWorktreeId(normalizeWorkspaceSessionKeyToWorkspaceId(key))
    const bucket = byRepo.get(repoId)
    if (bucket) {
      bucket.push(key)
    } else {
      byRepo.set(repoId, [key])
    }
  }
  persistedKeysByRepoCache.set(session, byRepo)
  return byRepo
}

/** Match hydration: floating and folder workspaces always survive, and teammates' own by its rule. */
function invalidWorkspaceKeys(
  session: WorkspaceSessionState,
  catalog: WorkspaceValidityCatalog,
  inScope: (key: string) => boolean
): string[] {
  const persisted = [...collectPersistedWorktreeIdsForSessionHydration(session)].filter(
    (key) =>
      inScope(key) &&
      key !== FLOATING_TERMINAL_WORKTREE_ID &&
      parseWorkspaceKey(key)?.type !== 'folder'
  )
  const valid = buildValidWorktreeIdsForSessionHydration(
    catalog,
    persisted.map(normalizeWorkspaceSessionKeyToWorkspaceId)
  )
  return persisted.filter((key) => !valid.has(normalizeWorkspaceSessionKeyToWorkspaceId(key)))
}

function dropInvalidWorkspaces(
  store: PurgeStore,
  keysToDrop: (session: WorkspaceSessionState) => readonly string[],
  options?: WorkspaceSessionOwnerRemovalOptions
): void {
  const targets: HostWorktreeTarget[] = []
  const modifiedSessions: WorkspaceSessionState[] = []
  for (const hostId of store.getAllWorkspaceSessionPartitionIds()) {
    // A missing paired-host catalog cannot prove its workspaces invalid.
    if (ownedByPairedHost(hostId)) {
      continue
    }
    const session = store.getWorkspaceSession(hostId)
    const keys = keysToDrop(session)
    if (keys.length === 0) {
      continue
    }
    const executionHostId = executionHostOfPartition(hostId)
    for (const key of keys) {
      targets.push(hostWorktreeTarget({ id: key, hostId: executionHostId }))
    }
    modifiedSessions.push(session)
  }
  if (targets.length === 0) {
    return
  }
  store.parts.sessions.removeWorkspaceSessionStateForWorktrees(targets, options)
  for (const session of modifiedSessions) {
    persistedKeysByRepoCache.delete(session)
  }
}

/** Before listing, purge only unregistered repos; paired-host and staged-migration repos still count. */
export function dropInvalidWorkspaceLayoutsAtLoad(store: PurgeStore, state: PersistedState): void {
  const repoIds = loadValidRepoIds(store.getRepos(), state)
  if (!repoIds) {
    return
  }
  const catalog: WorkspaceValidityCatalog = {
    repos: [...repoIds].map((id) => ({ id })),
    worktreesByRepo: {}
  }
  dropInvalidWorkspaces(store, (session) => invalidWorkspaceKeys(session, catalog, () => true))
}

/** Authoritative scans can invalidate absent workspaces; hidden rows must retain their tabs. */
export function dropWorkspacesTheListingInvalidates(
  store: PurgeStore,
  result: DetectedWorktreeListResult | { providerAbortStatus: unknown } | null
): void {
  if (!result || 'providerAbortStatus' in result) {
    return
  }
  const { repoId, catalogVersion } = result
  // Catalog mutations since scan start make absence evidence stale.
  if (
    !catalogVersion ||
    isWorktreeCatalogVersionBefore(catalogVersion, getLocalWorktreeCatalogVersion(repoId))
  ) {
    return
  }
  // One host's scan cannot invalidate keys shared by same-ID repos on other hosts.
  const repos = store.getRepos()
  const [repo, duplicate] = repos.filter((candidate) => candidate.id === repoId)
  if (!repo || duplicate || (result.repoKind && getRepoKind(repo) !== result.repoKind)) {
    return
  }
  const { path } = repo
  if (getRepoKind(repo) !== 'folder') {
    // Non-authoritative scans cannot prove deletion for a registered git repo (#1158).
    if (!result.authoritative) {
      return
    }
    const validIds = new Set(result.worktrees.map((worktree) => worktree.id))
    const hostId = getRepoExecutionHostId(repo)
    forgetWorkspacesRemovedInOrca(hostId, validIds)
    const keepsUnsavedTexts = keepsTextsWhenMissing(() => hostId)
    dropInvalidWorkspaces(
      store,
      (session) =>
        (persistedKeysByRepoId(session).get(repoId) ?? []).filter(
          (key) =>
            !validIds.has(normalizeWorkspaceSessionKeyToWorkspaceId(key)) &&
            !(keepsUnsavedTexts(key) && holdsOnlyMissingWorkspaceTexts(session, key))
        ),
      { keepsUnsavedTexts, dropsTextlessFiles: true }
    )
    return
  }
  const catalog: WorkspaceValidityCatalog = {
    repos,
    worktreesByRepo: { [repoId]: result.worktrees },
    detectedWorktreesByRepo: { [repoId]: result }
  }
  dropInvalidWorkspaces(store, (session) =>
    invalidWorkspaceKeys(session, catalog, (key) => {
      const worktreeId = normalizeWorkspaceSessionKeyToWorkspaceId(key)
      return path !== undefined && repoCatalogCoversWorktree({ ...repo, path }, worktreeId)
    })
  )
}
