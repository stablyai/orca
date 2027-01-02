import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  dropRuntimeHostedCatalogRows,
  isRemovedRuntimeEnvironmentId,
  isRemovedRuntimeHostId
} from '@/store/host-catalog/removed-runtime-host-rows'
import type { AppState } from '@/store/types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  dropEmptyRowsOfRetiredRepos,
  retiredRepoIdsOf,
  withDetectedRows
} from '../removed-runtime-host-caches'
import { dropWorktreeRowsForRemovedRuntimeEnvironments } from '../stale-runtime-worktree-rows'
import { workspaceSurvivingHosts } from './host-twin-purge-scopes'
import type { WorktreePurgeTarget } from './worktree-purge-target'

const HOSTED_CATALOGS = [
  'repos',
  'projectHostSetups',
  'projectGroups',
  'folderWorkspaces',
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'restoredRuntimeHostIdByWorkspaceSessionKey'
] as const satisfies readonly (keyof AppState)[]

type HostedCatalogs = Pick<AppState, (typeof HOSTED_CATALOGS)[number]>

type RemovedRuntimeHostOwnership = {
  /** The workspaces the removed hosts owned. */
  targets: WorktreePurgeTarget[]
  /** The catalogs without the removed hosts' rows; an unchanged catalog keeps its reference. */
  remaining: HostedCatalogs
}

type OwnedRow = { hostId?: ExecutionHostId; runtimeOwnerEnvironmentId?: string }

/** Which workspaces belonged to the removed hosts, and the catalogs that remain without them. */
export function separateRemovedRuntimeHosts(
  s: AppState,
  removed: ReadonlySet<string>
): RemovedRuntimeHostOwnership {
  const owners = new RepoOwnerEvidence()
  const targets = new PurgeTargetList()
  const keepHosted = <T>(
    rows: readonly T[],
    hostIdOf: (row: T) => string | null | undefined,
    repoIdOf: (row: T) => string | undefined
  ): readonly T[] => {
    const kept = rows.filter((row) => {
      const ownerRemoved = isRemovedRuntimeHostId(hostIdOf(row), removed)
      const repoId = repoIdOf(row)
      if (repoId) {
        owners.record(repoId, ownerRemoved)
      }
      return !ownerRemoved
    })
    return kept.length === rows.length ? rows : kept
  }

  const repos = keepHosted(s.repos, getRepoExecutionHostId, (repo) => repo.id)
  // Why: a repoId-less setup on the removed host can still split a surviving project group, so drop every setup it owns.
  const projectHostSetups = keepHosted(
    s.projectHostSetups,
    (setup) => setup.hostId,
    (setup) => setup.repoId
  )
  const projectGroups = dropRuntimeHostedCatalogRows(s.projectGroups, removed)
  const folderWorkspaces = dropRuntimeHostedCatalogRows(selectFolderWorkspaces(s), removed)

  const worktreesByRepo = selectWorktreesByRepo(s)
  const detectedWorktreesByRepo = selectDetectedWorktreesByRepo(s)
  const detectedRows = Object.fromEntries(
    Object.entries(detectedWorktreesByRepo).map(([repoId, result]) => [repoId, result.worktrees])
  )
  // Why: repo/setup catalogs can lag session hydration, so hosted worktree rows are ownership evidence during that gap.
  recordRowOwners(owners, worktreesByRepo, removed)
  recordRowOwners(owners, detectedRows, removed)

  for (const folder of selectFolderWorkspaces(s)) {
    if (isRemovedRuntimeHostId(folder.executionHostId, removed)) {
      const hostId = parseExecutionHostId(folder.executionHostId)?.id
      if (hostId) {
        targets.add(folderWorkspaceKey(folder.id), hostId)
      }
    }
  }
  const releasedSessionOwners = releaseRestoredSessions(s, removed, owners, targets)
  const restoredRuntimeHostIdByWorkspaceSessionKey = handFoldersToTheirSurvivor(
    s,
    removed,
    targets.list,
    releasedSessionOwners,
    folderWorkspaces
  )

  // Why: legacy rows predate host stamps; every owner record must agree no host survives before an unhosted row is retired.
  const ownerless = owners.repoIdsWithoutSurvivor()
  const worktreeDrop = dropWorktreeRowsForRemovedRuntimeEnvironments(
    worktreesByRepo,
    removed,
    ownerless
  )
  const detectedDrop = dropWorktreeRowsForRemovedRuntimeEnvironments(
    detectedRows,
    removed,
    ownerless
  )
  // A repo that left `repos` with no owner left keeps no empty row list behind.
  const retired = retiredRepoIdsOf(s.repos, ownerless)
  const keptWorktreeRows = dropEmptyRowsOfRetiredRepos(worktreeDrop.rowsByRepo, retired)
  const keptDetectedRows = dropEmptyRowsOfRetiredRepos(detectedDrop.rowsByRepo, retired)
  for (const row of [...worktreeDrop.removedRows, ...detectedDrop.removedRows]) {
    const environmentId = row.runtimeOwnerEnvironmentId
    targets.add(
      row.id,
      environmentId && isRemovedRuntimeEnvironmentId(environmentId, removed)
        ? toRuntimeExecutionHostId(environmentId)
        : row.hostId
    )
  }
  // Why: terminal tabs hydrate before worktree metadata, so session-only ids for owner-less repos still need purging.
  for (const workspaceId of ownerless.size > 0 ? Object.keys(s.tabsByWorktree) : []) {
    const scope = parseWorkspaceKey(workspaceId)
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
    if (scope?.type !== 'folder' && ownerless.has(getRepoIdFromWorktreeId(worktreeId))) {
      targets.add(worktreeId, undefined)
    }
  }

  return {
    targets: targets.list,
    remaining: {
      repos,
      projectHostSetups,
      projectGroups,
      folderWorkspaces,
      worktreesByRepo: keptWorktreeRows,
      detectedWorktreesByRepo:
        keptDetectedRows === detectedRows
          ? detectedWorktreesByRepo
          : withDetectedRows(detectedWorktreesByRepo, keptDetectedRows),
      restoredRuntimeHostIdByWorkspaceSessionKey
    }
  }
}

/** The catalogs to write: those that lost rows. */
export function changedCatalogs(s: AppState, remaining: HostedCatalogs): Partial<HostedCatalogs> {
  const patch: Partial<HostedCatalogs> = { ...remaining }
  for (const key of HOSTED_CATALOGS) {
    if (patch[key] === s[key]) {
      delete patch[key]
    }
  }
  return patch
}

class RepoOwnerEvidence {
  private readonly removed = new Set<string>()
  private readonly surviving = new Set<string>()

  record(repoId: string, ownerRemoved: boolean): void {
    const owners = ownerRemoved ? this.removed : this.surviving
    owners.add(repoId)
  }

  repoIdsWithoutSurvivor(): ReadonlySet<string> {
    return new Set([...this.removed].filter((repoId) => !this.surviving.has(repoId)))
  }
}

/** One target per host and workspace, in the order found. */
class PurgeTargetList {
  readonly list: WorktreePurgeTarget[] = []
  private readonly seen = new Set<string>()

  add(id: string, hostId: ExecutionHostId | undefined): void {
    const identity = `${hostId ?? ''}\u0000${id}`
    if (!this.seen.has(identity)) {
      this.seen.add(identity)
      this.list.push(hostId ? { id, hostId } : { id })
    }
  }
}

function recordRowOwners(
  owners: RepoOwnerEvidence,
  rowsByRepo: Record<string, readonly OwnedRow[]>,
  removed: ReadonlySet<string>
): void {
  for (const [repoId, rows] of Object.entries(rowsByRepo)) {
    for (const { hostId, runtimeOwnerEnvironmentId } of rows) {
      if (runtimeOwnerEnvironmentId) {
        owners.record(repoId, isRemovedRuntimeEnvironmentId(runtimeOwnerEnvironmentId, removed))
      } else if (hostId) {
        owners.record(repoId, isRemovedRuntimeHostId(hostId, removed))
      }
    }
  }
}

/** Restored session ownership is authoritative even before catalog rows hydrate. */
function releaseRestoredSessions(
  s: AppState,
  removed: ReadonlySet<string>,
  owners: RepoOwnerEvidence,
  targets: PurgeTargetList
): AppState['restoredRuntimeHostIdByWorkspaceSessionKey'] {
  const current = s.restoredRuntimeHostIdByWorkspaceSessionKey
  const released: string[] = []
  for (const [workspaceKey, hostId] of Object.entries(current)) {
    const scope = parseWorkspaceKey(workspaceKey)
    const workspaceId = scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
    const ownerRemoved = isRemovedRuntimeHostId(hostId, removed)
    if (scope?.type !== 'folder') {
      owners.record(getRepoIdFromWorktreeId(workspaceId), ownerRemoved)
    }
    if (ownerRemoved) {
      targets.add(workspaceId, hostId)
      released.push(workspaceKey)
    }
  }
  if (released.length === 0) {
    return current
  }
  const next = { ...current }
  for (const workspaceKey of released) {
    delete next[workspaceKey]
  }
  return next
}

/** Why: a survivor whose folder row has not hydrated would otherwise save its kept surfaces into the local partition. */
function handFoldersToTheirSurvivor(
  s: AppState,
  removed: ReadonlySet<string>,
  targets: readonly WorktreePurgeTarget[],
  sessionOwners: AppState['restoredRuntimeHostIdByWorkspaceSessionKey'],
  remainingFolders: AppState['folderWorkspaces']
): AppState['restoredRuntimeHostIdByWorkspaceSessionKey'] {
  const removedHostIds = new Set([...removed].map(toRuntimeExecutionHostId))
  let next = sessionOwners
  for (const { id, hostId } of targets) {
    if (
      !hostId ||
      parseWorkspaceKey(id)?.type !== 'folder' ||
      next[id] ||
      remainingFolders.some((folder) => folderWorkspaceKey(folder.id) === id)
    ) {
      continue
    }
    // A removed machine's relayed WSL host went with it, so it is no survivor either.
    const survivors = workspaceSurvivingHosts(s, id, removedHostIds).filter(
      (survivor) => !isRemovedRuntimeHostId(survivor, removed)
    )
    if (survivors.length === 1 && parseExecutionHostId(survivors[0])?.kind === 'runtime') {
      next = { ...next, [id]: survivors[0] }
    }
  }
  return next
}
