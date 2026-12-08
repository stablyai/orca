// Main and renderer must share workspace validity or load will resurrect layouts one side discarded.

import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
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

type WorkspaceValidityCatalog = Parameters<typeof buildValidWorktreeIdsForSessionHydration>[0]

type PurgeStore = {
  getRepos(): readonly (Pick<Repo, 'id' | 'kind'> & Partial<Pick<Repo, 'path'>>)[]
  getWorkspaceSession(hostId?: string | null): WorkspaceSessionState
  getAllWorkspaceSessionPartitionIds(): WorkspaceSessionPartitionId[]
  removeWorkspaceSessionStateForWorktree(target: HostWorktreeTarget): void
}

const ownedByPairedHost = (hostId: string | null | undefined): boolean =>
  parseExecutionHostId(hostId)?.kind === 'runtime'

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
  catalog: WorkspaceValidityCatalog,
  inScope: (key: string) => boolean = () => true
): void {
  for (const hostId of store.getAllWorkspaceSessionPartitionIds()) {
    // A missing paired-host catalog cannot prove its workspaces invalid.
    if (ownedByPairedHost(hostId)) {
      continue
    }
    for (const key of invalidWorkspaceKeys(store.getWorkspaceSession(hostId), catalog, inScope)) {
      store.removeWorkspaceSessionStateForWorktree(
        hostWorktreeTarget({ id: key, hostId: executionHostOfPartition(hostId) })
      )
    }
  }
}

/** Before listing, purge only unregistered repos; paired-host and staged-migration repos still count. */
export function dropInvalidWorkspaceLayoutsAtLoad(store: PurgeStore, state: PersistedState): void {
  const repoIds = new Set(store.getRepos().map((repo) => repo.id))
  for (const staged of state.orcadMigrationStagedCatalogs ?? []) {
    for (const repo of staged.manifest.payload.repositories) {
      repoIds.add(repo.id)
    }
  }
  for (const [worktreeId, meta] of Object.entries(state.worktreeMeta)) {
    if (ownedByPairedHost(meta.hostId)) {
      repoIds.add(getRepoIdFromWorktreeId(worktreeId))
    }
  }
  for (const [hostId, session] of Object.entries(state.workspaceSessionsByHostId ?? {})) {
    if (session && ownedByPairedHost(hostId)) {
      for (const key of collectPersistedWorktreeIdsForSessionHydration(session)) {
        repoIds.add(getRepoIdFromWorktreeId(key))
      }
    }
  }
  dropInvalidWorkspaces(store, {
    repos: [...repoIds].map((id) => ({ id })),
    worktreesByRepo: {}
  })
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
  dropInvalidWorkspaces(
    store,
    {
      repos,
      worktreesByRepo: { [repoId]: result.worktrees },
      detectedWorktreesByRepo: { [repoId]: result }
    },
    (key) => {
      const worktreeId = normalizeWorkspaceSessionKeyToWorkspaceId(key)
      return getRepoKind(repo) === 'folder'
        ? path !== undefined && repoCatalogCoversWorktree({ ...repo, path }, worktreeId)
        : getRepoIdFromWorktreeId(worktreeId) === repoId
    }
  )
}
