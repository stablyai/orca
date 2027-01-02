import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { addWorkspaceSessionWorktreeOwners } from '../restoring-sessions/session-worktree-ownership'
import { splitWorktreeId } from '#shared/worktree/id'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { SESSION_FIELDS_PRUNED_BY_OWNER_KEY } from '../../orca-profiles/project-transfer/profile-project-session-field-disposition'
import {
  addRecordedWslMovedRepoIds,
  canProveRepoIdsNotWslMoved
} from '../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { ownerKeyWorktreeIds } from '../../orca-profiles/project-transfer/profile-project-worktree-identity'
import type { WorkspaceLineage } from '#shared/worktree/lineage-types'

/** Paired-host catalogs live on the remote host. */
const isPairedHost = (hostId: string | null | undefined): boolean =>
  parseExecutionHostId(hostId)?.kind === 'runtime'

function ownerKeyRepoIds(ownerKey: string | null | undefined): string[] {
  return ownerKey
    ? ownerKeyWorktreeIds(ownerKey).flatMap((worktreeId) => {
        const repoId = splitWorktreeId(worktreeId)?.repoId
        return repoId ? [repoId] : []
      })
    : []
}

type Sessions = readonly (WorkspaceSessionState | undefined)[]

/** Retain paired-host rows: their absent local catalog cannot prove deletion before pairing (#17776). */
function retainPairedHostRepos(state: PersistedState, liveRepoIds: Set<string>): Sessions {
  const retainOwner = (ownerKey: string | null | undefined): void => {
    for (const repoId of ownerKeyRepoIds(ownerKey)) {
      liveRepoIds.add(repoId)
    }
  }
  // This walker requires the shape but uses only addOwner.
  const retainCollector = { owners: new Set<string>(), addOwner: retainOwner }
  for (const [hostId, session] of Object.entries(state.workspaceSessionsByHostId ?? {})) {
    if (session && isPairedHost(hostId)) {
      addWorkspaceSessionWorktreeOwners(session, retainCollector)
    }
  }
  const sessions: Sessions = [
    state.workspaceSession,
    ...Object.values(state.workspaceSessionsByHostId ?? {})
  ]
  // A server that owns its layout leaves no partition here, only the active workspace's host.
  for (const session of sessions) {
    if (isPairedHost(session?.activeWorkspaceExecutionHostId)) {
      retainOwner(session?.activeWorktreeId)
      retainOwner(session?.activeWorkspaceKey)
    }
  }
  for (const [worktreeId, meta] of Object.entries(state.worktreeMeta)) {
    if (isPairedHost(meta.hostId)) {
      retainOwner(worktreeId)
    }
  }
  for (const alias of Object.keys(state.worktreeIdentityAliases ?? {})) {
    if (isPairedHost(getExecutionHostIdFromWorktreeHostIdentity(alias))) {
      retainOwner(getWorktreeIdFromHostIdentity(alias))
    }
  }
  return sessions
}

function retainStagedRepos(state: PersistedState, liveRepoIds: Set<string>): void {
  // Staged imports own recovery rows before repo registration.
  for (const staged of state.orcadMigrationStagedCatalogs ?? []) {
    for (const repo of staged.manifest.payload.repositories) {
      liveRepoIds.add(repo.id)
    }
  }
}

type OrphanRepoCollector = {
  orphanRepoIds: Set<string>
  /** Only full repo::path locators prove repo identity; bare folder/revision keys could delete live sessions. */
  addWorktreeId: (worktreeId: string | null | undefined) => void
  /** Ambiguous owner keys seed removal only when neither reading names a live repo. */
  addOwnerKey: (ownerKey: string) => void
}

function createOrphanRepoCollector(liveRepoIds: ReadonlySet<string>): OrphanRepoCollector {
  const orphanRepoIds = new Set<string>()
  const addWorktreeId = (worktreeId: string | null | undefined): void => {
    const repoId = worktreeId ? splitWorktreeId(worktreeId)?.repoId : undefined
    if (repoId && !liveRepoIds.has(repoId)) {
      orphanRepoIds.add(repoId)
    }
  }
  const addOwnerKey = (ownerKey: string): void => {
    const repoIds = ownerKeyRepoIds(ownerKey)
    if (repoIds.length > 0 && repoIds.every((repoId) => !liveRepoIds.has(repoId))) {
      for (const repoId of repoIds) {
        orphanRepoIds.add(repoId)
      }
    }
  }
  return { orphanRepoIds, addWorktreeId, addOwnerKey }
}

function collectCatalogOrphans(
  state: PersistedState,
  { addWorktreeId, addOwnerKey }: OrphanRepoCollector
): void {
  // Retain bounded presets/name registries; reissuing retired names could collide with old agent state.
  for (const worktreeId in state.worktreeMeta) {
    if (Object.hasOwn(state.worktreeMeta, worktreeId)) {
      addWorktreeId(worktreeId)
    }
  }
  if (state.worktreeIdentityAliases) {
    for (const alias in state.worktreeIdentityAliases) {
      if (Object.hasOwn(state.worktreeIdentityAliases, alias)) {
        addWorktreeId(getWorktreeIdFromHostIdentity(alias))
      }
    }
  }
  for (const childId in state.worktreeLineageById) {
    if (!Object.hasOwn(state.worktreeLineageById, childId)) {
      continue
    }
    addWorktreeId(childId)
    addWorktreeId(state.worktreeLineageById[childId].parentWorktreeId)
  }
  const workspaceLineage: Record<string, WorkspaceLineage> = state.workspaceLineageByChildKey
  for (const childKey in workspaceLineage) {
    if (!Object.hasOwn(workspaceLineage, childKey)) {
      continue
    }
    addOwnerKey(childKey)
    addOwnerKey(workspaceLineage[childKey].parentWorkspaceKey)
  }
  // Never the cross-store parent: its repo id belongs to another store.
  if (state.crossStoreLineageByChildKey) {
    for (const childKey in state.crossStoreLineageByChildKey) {
      if (Object.hasOwn(state.crossStoreLineageByChildKey, childKey)) {
        addOwnerKey(childKey)
      }
    }
  }
  for (const selections of Object.values(state.mobileClientTabSelectionsByDeviceId ?? {})) {
    for (const worktreeId of Object.keys(selections)) {
      addWorktreeId(worktreeId)
    }
  }
}

function collectSessionOrphans(
  session: WorkspaceSessionState,
  { addWorktreeId, addOwnerKey }: OrphanRepoCollector
): void {
  for (const field of SESSION_FIELDS_PRUNED_BY_OWNER_KEY) {
    for (const ownerKey of Object.keys(
      (session[field] as Record<string, unknown> | undefined) ?? {}
    )) {
      addOwnerKey(ownerKey)
    }
  }
  for (const ownerKey of Object.keys(session.tabsByWorktree ?? {})) {
    addOwnerKey(ownerKey)
  }
  for (const ownerKey of Object.keys(session.browserTabsByWorktree ?? {})) {
    addOwnerKey(ownerKey)
  }
  // These references bypass owner-indexed pruning and need explicit collection.
  for (const ownerKey of [
    // Unstamped, it may be a paired workspace; a local one also leaves a visit entry.
    ...(session.activeWorkspaceExecutionHostId
      ? [session.activeWorktreeId, session.activeWorkspaceKey]
      : []),
    ...(session.activeWorktreeIdsOnShutdown ?? [])
  ]) {
    if (ownerKey) {
      addOwnerKey(ownerKey)
    }
  }
  // Bare repo-keyed revisions cannot prove ownership; locator evidence seeds their eventual cleanup.
  for (const record of Object.values(session.sleepingAgentSessionsByPaneKey ?? {})) {
    addWorktreeId(record.worktreeId)
  }
  for (const tombstone of Object.values(session.terminalSurfaceTombstonesByPaneKey ?? {})) {
    addWorktreeId(tombstone.worktreeId)
  }
  for (const record of Object.values(session.closedTerminalTabTombstonesByTabId ?? {})) {
    addWorktreeId(record.worktreeId)
  }
}

export function collectDeregisteredRepoIds(state: PersistedState): Set<string> {
  // Unread, the moved-chat record can't tell a moved project's chats from a removed repo's.
  if (!canProveRepoIdsNotWslMoved()) {
    return new Set()
  }
  const liveRepoIds = new Set(state.repos.map((repo) => repo.id))
  // A moved project's chats outlive its retained row; its record keeps them, failing closed.
  addRecordedWslMovedRepoIds(liveRepoIds)
  const sessions = retainPairedHostRepos(state, liveRepoIds)
  retainStagedRepos(state, liveRepoIds)
  const collector = createOrphanRepoCollector(liveRepoIds)
  collectCatalogOrphans(state, collector)
  for (const session of sessions) {
    if (session) {
      collectSessionOrphans(session, collector)
    }
  }
  return collector.orphanRepoIds
}
