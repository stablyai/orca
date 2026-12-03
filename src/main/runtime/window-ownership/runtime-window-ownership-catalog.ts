import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  projectIdentityOf,
  workspaceIdentityOf,
  type ProjectIdentity,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import {
  folderWorkspaceKey,
  getActiveSidebarWorkspaceId,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import {
  OWN_LINEAGE_STORE_KEY,
  buildCrossStoreLineageViewOfRows
} from '../../../shared/worktree/lineage/cross-store-lineage-resolution'
import { folderLineageEdgeOf } from '../../../shared/worktree/lineage/folder-lineage-parents'
import type { WorkspaceLineageEdge } from '../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../shared/worktree/types'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from '../sidebar-inputs/workspace-rows/workspace-rows-producer'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import { readEditorDraftsForWorkspacesFromStore } from './window-ownership-editor-drafts'
import type { WindowOwnershipCatalogPort } from './window-ownership-ports'
import { describeWindowClaimTitle, describeWindowClaimTitles } from './window-claim-title'
import { worktreeFromPairedOwnershipRow } from './paired-server-worktree-row'

export type RuntimeWindowOwnershipCatalogDeps = {
  readonly getStore: () => RuntimeStore | null
  readonly getWorkspaceRows: () => WorkspaceRowsProducer | null
  readonly getPairedServerRows: () => PairedServerRowsProducer | null
  readonly getCachedResolvedWorktrees: () => readonly ResolvedWorktree[] | undefined
  readonly refreshResolvedWorktrees?: () => Promise<void>
  readonly getPendingCreatedWorktrees?: () => ReadonlyMap<WorkspaceIdentity, Worktree>
  readonly getOwnInstallationId: () => string | undefined
}

const rowHostOf = (hostId?: string | null): ExecutionHostId =>
  normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID

export function createRuntimeWindowOwnershipCatalog(
  deps: RuntimeWindowOwnershipCatalogDeps
): WindowOwnershipCatalogPort {
  const collectUnfilteredRows = () => {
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

    // Overlay recently created/re-created worktrees first so placement sees fresh rows and new instanceIds before the async git scan finishes.
    for (const [identity, wt] of deps.getPendingCreatedWorktrees?.() ?? []) {
      pushUnique(identity, wt)
    }

    const localWorktrees =
      deps.getWorkspaceRows()?.resolvedWorktrees() ?? deps.getCachedResolvedWorktrees() ?? []
    for (const wt of localWorktrees) {
      const hostId = rowHostOf(wt.hostId)
      pushUnique(workspaceIdentityOf(hostId, wt.id), wt.hostId === hostId ? wt : { ...wt, hostId })
    }

    for (const folder of store?.getFolderWorkspaces?.() ?? []) {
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

    return { store, rows, installationIdByStoreKey, pairedMetaByIdentity }
  }

  return {
    getMembershipInput() {
      const { store, rows, installationIdByStoreKey, pairedMetaByIdentity } =
        collectUnfilteredRows()
      const lineageById = store?.getAllWorktreeLineage?.() ?? {}
      const ownCrossStore = store?.getAllCrossStoreWorkspaceLineage?.() ?? {}
      const ownWorkspaceLineage = store?.getAllWorkspaceLineage?.() ?? {}
      const crossStoreLineage = buildCrossStoreLineageViewOfRows(
        rows,
        (row) => {
          const hostId = normalizeExecutionHostId(row.hostId) ?? LOCAL_EXECUTION_HOST_ID
          const paired = pairedMetaByIdentity.get(workspaceIdentityOf(hostId, row.id))
          if (paired) {
            return paired.crossStoreParent
          }
          return ownCrossStore[row.id]
        },
        installationIdByStoreKey
      )
      return {
        rows,
        lineageById,
        crossStoreLineage,
        folderRecordOf: (row) => {
          const hostId = normalizeExecutionHostId(row.hostId) ?? LOCAL_EXECUTION_HOST_ID
          const paired = pairedMetaByIdentity.get(workspaceIdentityOf(hostId, row.id))
          if (paired) {
            return folderLineageEdgeOf(paired.workspaceLineage ?? null, row.instanceId)
          }
          return folderLineageEdgeOf(ownWorkspaceLineage[row.id] ?? null, row.instanceId)
        }
      }
    },

    getRestoreCatalogSnapshot() {
      const store = deps.getStore()
      const registeredProjects = new Set<ProjectIdentity>()
      const existingFolderWorkspaces = new Set<WorkspaceIdentity>()
      const knownInstanceIdByWorkspace = new Map<WorkspaceIdentity, string>()
      const archivedWorkspaces = new Set<WorkspaceIdentity>()

      if (store) {
        const repoHostIds = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
        for (const repo of store.getRepos()) {
          const hostId = getRepoExecutionHostId(repo)
          registeredProjects.add(projectIdentityOf(hostId, repo.id))
          repoHostIds.add(hostId)
        }
        for (const folder of store.getFolderWorkspaces?.() ?? []) {
          const hostId = normalizeExecutionHostId(folder.executionHostId) ?? LOCAL_EXECUTION_HOST_ID
          const identity = workspaceIdentityOf(hostId, folderWorkspaceKey(folder.id))
          existingFolderWorkspaces.add(identity)
          if (folder.isArchived) {
            archivedWorkspaces.add(identity)
          }
        }
        for (const hostId of repoHostIds) {
          for (const [worktreeId, meta] of Object.entries(
            readAllWorktreeMetaForHost(store, hostId)
          )) {
            const identity = workspaceIdentityOf(hostId, worktreeId)
            if (meta.isArchived) {
              archivedWorkspaces.add(identity)
            }
            if (meta.instanceId) {
              knownInstanceIdByWorkspace.set(identity, meta.instanceId)
            }
          }
        }
      }

      const { rows } = collectUnfilteredRows()
      for (const row of rows) {
        const hostId = normalizeExecutionHostId(row.hostId) ?? LOCAL_EXECUTION_HOST_ID
        const identity = workspaceIdentityOf(hostId, row.id)
        if (row.instanceId) {
          knownInstanceIdByWorkspace.set(identity, row.instanceId)
        }
        if (row.isArchived) {
          archivedWorkspaces.add(identity)
        }
      }

      return {
        registeredProjects,
        existingFolderWorkspaces,
        knownInstanceIdByWorkspace,
        archivedWorkspaces
      }
    },

    hasProject(hostId, repoId) {
      const store = deps.getStore()
      if (
        store
          ?.getRepos()
          .some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId)
      ) {
        return true
      }
      const pairedSnapshot = deps.getPairedServerRows()?.peekSnapshot()
      if (pairedSnapshot) {
        for (const server of pairedSnapshot.servers) {
          if (server.hostId === hostId && server.rows.some((row) => row.repoId === repoId)) {
            return true
          }
        }
      }
      return false
    },

    findWorkspaceRow(hostId, workspaceKey) {
      if (workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
        return { exists: hostId === LOCAL_EXECUTION_HOST_ID, isArchived: false, isFloating: true }
      }
      const store = deps.getStore()
      const parsedScope = parseWorkspaceKey(workspaceKey)
      if (parsedScope?.type === 'folder') {
        const folder = store?.getFolderWorkspace?.(parsedScope.folderWorkspaceId)
        if (
          folder &&
          (normalizeExecutionHostId(folder.executionHostId) ?? LOCAL_EXECUTION_HOST_ID) === hostId
        ) {
          return { exists: true, isArchived: folder.isArchived === true, isFolder: true }
        }
      }
      for (const row of collectUnfilteredRows().rows) {
        const rowHost = normalizeExecutionHostId(row.hostId) ?? LOCAL_EXECUTION_HOST_ID
        if (rowHost === hostId && row.id === workspaceKey) {
          return { exists: true, isArchived: row.isArchived === true, instanceId: row.instanceId }
        }
      }
      const meta = store?.getWorktreeMetaForHost?.(workspaceKey, hostId)
      if (meta) {
        return { exists: true, isArchived: meta.isArchived === true, instanceId: meta.instanceId }
      }
      return { exists: false, isArchived: false }
    },

    getMainActiveWorkspace() {
      const session = deps.getStore()?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
      const workspaceKey = getActiveSidebarWorkspaceId(
        session?.activeWorkspaceKey ?? null,
        session?.activeWorktreeId ?? null
      )
      if (!workspaceKey) {
        return null
      }
      const hostId =
        normalizeExecutionHostId(session?.activeWorkspaceExecutionHostId) ?? LOCAL_EXECUTION_HOST_ID
      return { hostId, workspaceKey }
    },

    getMainActiveRepoId() {
      return deps.getStore()?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.activeRepoId ?? null
    },

    readEditorDraftsForWorkspaces(workspaces) {
      return readEditorDraftsForWorkspacesFromStore(deps.getStore(), workspaces)
    },

    describeClaimTitle(claim, options) {
      return describeWindowClaimTitle({
        claim,
        store: deps.getStore(),
        pairedServerRows: deps.getPairedServerRows(),
        collectRows: () => collectUnfilteredRows().rows,
        options
      })
    },

    describeClaimTitles(claims, options) {
      return describeWindowClaimTitles({
        claims,
        store: deps.getStore(),
        pairedServerRows: deps.getPairedServerRows(),
        collectRows: () => collectUnfilteredRows().rows,
        options
      })
    },
    async waitForInitialRows() {
      const producer = deps.getWorkspaceRows()
      if (producer) {
        // ready() is a no-op when already fresh and triggers one scan when unprimed or stale.
        await producer.ready()
        return
      }
      await deps.refreshResolvedWorktrees?.()
    }
  }
}
