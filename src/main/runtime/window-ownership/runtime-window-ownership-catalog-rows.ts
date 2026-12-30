import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  folderWorkspaceToWorktree,
  getFolderWorkspaceWorktreeHostId
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { workspaceIdentityOf, type WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { OWN_LINEAGE_STORE_KEY } from '#shared/worktree/lineage/cross-store-lineage-resolution'
import type { WorkspaceLineageEdge } from '#shared/worktree/lineage-types'
import { isNonProjectWorkspaceRow } from '#shared/window-ownership/project-membership-roots'
import type { ItemGoneEvent } from '#shared/window-ownership/window-claim-mutations'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { prunePendingWorktreesForItemGone } from './runtime-window-ownership-bot-catalog'
import type { RuntimeWindowOwnershipCatalogDeps } from './runtime-window-ownership-catalog'
import { worktreeFromPairedOwnershipRow } from './paired-server-worktree-row'

export const rowHostOf = (hostId?: string | null): ExecutionHostId =>
  normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID

// Keep the previous identities for ownership, but never use old rows to resolve new lineage.
export class WindowMembershipScan {
  private source?: readonly Worktree[]
  private remaining?: Map<WorkspaceIdentity, Worktree>

  read(scan: readonly Worktree[] | undefined): Iterable<Worktree> {
    if (scan && scan !== this.source) {
      this.source = scan
      this.remaining = undefined
    }
    return scan ? (this.remaining?.values() ?? scan) : []
  }

  missingFrom(seen: ReadonlySet<WorkspaceIdentity>): ReadonlySet<WorkspaceIdentity> {
    const missing = new Set<WorkspaceIdentity>()
    for (const row of this.remaining?.values() ?? this.source ?? []) {
      const identity = workspaceIdentityOf(rowHostOf(row.hostId), row.id)
      if (!row.isArchived && !seen.has(identity) && !isNonProjectWorkspaceRow(row)) {
        missing.add(identity)
      }
    }
    return missing
  }

  remove(
    event: ItemGoneEvent,
    scan: readonly Worktree[] | undefined,
    store: RuntimeStore | null
  ): void {
    this.read(scan)
    if (!this.source) {
      return
    }
    this.remaining ??= indexCatalogRowsByIdentity(this.source)
    if (
      event.kind === 'workspace' &&
      store?.getWorktreeMetaForHost(event.workspaceKey, event.hostId)?.isArchived
    ) {
      // Archived parents still connect their descendants to the project.
      const identity = workspaceIdentityOf(event.hostId, event.workspaceKey)
      const row = this.remaining.get(identity)
      if (row) {
        this.remaining.set(identity, { ...row, isArchived: true })
      }
    } else {
      prunePendingWorktreesForItemGone(this.remaining, event)
    }
  }

  clear(): void {
    this.source = undefined
    this.remaining = undefined
  }
}

export function collectUnfilteredCatalogRows(
  deps: RuntimeWindowOwnershipCatalogDeps,
  membershipScan?: WindowMembershipScan
) {
  const store = deps.getStore()
  const rows: Worktree[] = []
  const seen = new Set<WorkspaceIdentity>()
  const pushUnique = (identity: WorkspaceIdentity, row: Worktree): boolean => {
    if (seen.has(identity)) {
      return false
    }
    seen.add(identity)
    rows.push(row)
    return true
  }

  const produced = deps.getWorkspaceRows()?.resolvedWorktrees()
  const current = produced ?? deps.getCachedResolvedWorktrees()
  const localWorktrees = produced ?? membershipScan?.read(current) ?? current ?? []
  const pendingCreated = deps.getPendingCreatedWorktrees?.()
  for (const wt of localWorktrees) {
    const hostId = rowHostOf(wt.hostId)
    const identity = workspaceIdentityOf(hostId, wt.id)
    const pending = pendingCreated?.get(identity)
    // Scan rows stay authoritative once they carry the fresh instanceId; only supersede when a stale scan predates a re-create.
    const row =
      pending && pending.instanceId !== undefined && wt.instanceId !== pending.instanceId
        ? pending
        : wt.hostId === hostId
          ? wt
          : { ...wt, hostId }
    pushUnique(identity, row)
  }

  for (const [identity, wt] of pendingCreated ?? []) {
    pushUnique(identity, wt)
  }

  for (const folder of store?.getFolderWorkspaces() ?? []) {
    const hostId = rowHostOf(folder.executionHostId)
    pushUnique(
      workspaceIdentityOf(hostId, folderWorkspaceKey(folder.id)),
      folderWorkspaceToWorktree(folder)
    )
  }

  const pairedSnapshot = deps.getPairedServerRows()?.peekSnapshot()
  const installationIdByStoreKey = new Map<string, string | undefined>([
    [OWN_LINEAGE_STORE_KEY, deps.getOwnInstallationId()]
  ])
  const pairedMetaByIdentity = new Map<
    WorkspaceIdentity,
    { workspaceLineage?: WorkspaceLineageEdge | null; crossStoreParent?: unknown }
  >()

  for (const server of pairedSnapshot?.servers ?? []) {
    const hostId = normalizeExecutionHostId(server.hostId)
    if (!hostId) {
      continue
    }
    const parsedHost = parseExecutionHostId(hostId)
    if (parsedHost?.kind === 'runtime') {
      installationIdByStoreKey.set(
        parsedHost.environmentId,
        server.host?.installationId ?? undefined
      )
    }
    for (const row of server.rows) {
      const identity = workspaceIdentityOf(hostId, row.worktreeId)
      if (!pushUnique(identity, worktreeFromPairedOwnershipRow(hostId, row))) {
        continue
      }
      pairedMetaByIdentity.set(identity, {
        workspaceLineage: row.workspaceLineage,
        crossStoreParent: row.crossStoreParent
      })
    }
  }

  const unavailableWorktrees = current ? undefined : membershipScan?.missingFrom(seen)
  return {
    store,
    rows,
    installationIdByStoreKey,
    pairedMetaByIdentity,
    initialRowsAvailable: produced === undefined ? current !== undefined : produced !== null,
    unavailableWorktrees,
    pairedSnapshot
  }
}

export function findCatalogWorkspaceRow(
  deps: RuntimeWindowOwnershipCatalogDeps,
  hostId: ExecutionHostId,
  workspaceKey: string
): Worktree | undefined {
  const identity = workspaceIdentityOf(hostId, workspaceKey)
  const pending = deps.getPendingCreatedWorktrees?.().get(identity)
  const localWorktrees =
    deps.getWorkspaceRows()?.resolvedWorktrees() ?? deps.getCachedResolvedWorktrees() ?? []

  for (const wt of localWorktrees) {
    if (wt.id !== workspaceKey || rowHostOf(wt.hostId) !== hostId) {
      continue
    }
    // Scan rows stay authoritative once they carry the fresh instanceId; only supersede when a stale scan predates a re-create.
    if (pending && pending.instanceId !== undefined && wt.instanceId !== pending.instanceId) {
      return pending
    }
    return wt.hostId === hostId ? wt : { ...wt, hostId }
  }

  if (pending && pending.id === workspaceKey && rowHostOf(pending.hostId) === hostId) {
    return pending
  }

  const parsedScope = parseWorkspaceKey(workspaceKey)
  if (parsedScope?.type === 'folder') {
    for (const folder of deps.getStore()?.getFolderWorkspaces() ?? []) {
      if (
        folder.id === parsedScope.folderWorkspaceId &&
        rowHostOf(getFolderWorkspaceWorktreeHostId(folder)) === hostId
      ) {
        return folderWorkspaceToWorktree(folder)
      }
    }
  }

  const pairedSnapshot = deps.getPairedServerRows()?.peekSnapshot()
  for (const server of pairedSnapshot?.servers ?? []) {
    if (normalizeExecutionHostId(server.hostId) !== hostId) {
      continue
    }
    for (const row of server.rows) {
      if (row.worktreeId === workspaceKey) {
        return worktreeFromPairedOwnershipRow(hostId, row)
      }
    }
  }

  return undefined
}

export function indexCatalogRowsByIdentity(
  rows: readonly Worktree[]
): Map<WorkspaceIdentity, Worktree> {
  const rowsByIdentity = new Map<WorkspaceIdentity, Worktree>()
  for (const row of rows) {
    const rowKey = workspaceIdentityOf(rowHostOf(row.hostId), row.id)
    if (!rowsByIdentity.has(rowKey)) {
      rowsByIdentity.set(rowKey, row)
    }
  }
  return rowsByIdentity
}

export function lookupCatalogWorkspaceRow(
  deps: RuntimeWindowOwnershipCatalogDeps,
  hostId: ExecutionHostId,
  workspaceKey: string,
  findRow: (identity: WorkspaceIdentity) => Worktree | undefined
) {
  if (workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
    return { exists: hostId === LOCAL_EXECUTION_HOST_ID, isArchived: false, isFloating: true }
  }
  const store = deps.getStore()
  const parsedScope = parseWorkspaceKey(workspaceKey)
  if (parsedScope?.type === 'folder') {
    const folder = store?.getFolderWorkspace(parsedScope.folderWorkspaceId)
    if (folder && rowHostOf(folder.executionHostId) === hostId) {
      return { exists: true, isArchived: folder.isArchived === true, isFolder: true }
    }
  }
  const identity = workspaceIdentityOf(hostId, workspaceKey)
  const row = findRow(identity)
  if (row) {
    return { exists: true, isArchived: row.isArchived === true, instanceId: row.instanceId }
  }
  const meta = store?.getWorktreeMetaForHost(workspaceKey, hostId)
  if (meta) {
    return { exists: true, isArchived: meta.isArchived === true, instanceId: meta.instanceId }
  }
  return deps.getRemoteServerLayouts?.()?.hasWorkspace(identity)
    ? {
        exists: true,
        isArchived: false,
        ...(parsedScope?.type === 'folder' ? { isFolder: true } : {})
      }
    : { exists: false, isArchived: false }
}
