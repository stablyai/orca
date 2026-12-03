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
import type { PairedServerWorkspaceRow } from '../../../shared/sidebar-list/feed-facts/paired-server-rows'
import type { WorkspaceLineageEdge } from '../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../shared/worktree/types'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from '../sidebar-inputs/workspace-rows/workspace-rows-producer'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import { readEditorDraftsForWorkspacesFromStore } from './window-ownership-editor-drafts'
import type { WindowOwnershipCatalogPort } from './window-ownership-ports'

export type RuntimeWindowOwnershipCatalogDeps = {
  readonly getStore: () => RuntimeStore | null
  readonly getWorkspaceRows: () => WorkspaceRowsProducer | null
  readonly getPairedServerRows: () => PairedServerRowsProducer | null
  readonly getCachedResolvedWorktrees: () => readonly ResolvedWorktree[] | undefined
  readonly getOwnInstallationId: () => string | undefined
}

function worktreeFromPairedRow(hostId: ExecutionHostId, row: PairedServerWorkspaceRow): Worktree {
  const parsedHost = parseExecutionHostId(hostId)
  return {
    id: row.worktreeId,
    repoId: row.repoId,
    hostId,
    ...(parsedHost?.kind === 'runtime'
      ? { runtimeOwnerEnvironmentId: parsedHost.environmentId }
      : {}),
    path: row.path,
    head: '',
    branch: row.branch,
    isBare: false,
    isMainWorktree: row.isMainWorktree === true,
    displayName: row.displayName,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: row.isArchived === true,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...(row.instanceId ? { instanceId: row.instanceId } : {})
  }
}

export function createRuntimeWindowOwnershipCatalog(
  deps: RuntimeWindowOwnershipCatalogDeps
): WindowOwnershipCatalogPort {
  const collectUnfilteredRows = () => {
    const store = deps.getStore()
    const rows: Worktree[] = []
    const seen = new Set<WorkspaceIdentity>()

    const localWorktrees =
      deps.getWorkspaceRows()?.resolvedWorktrees() ?? deps.getCachedResolvedWorktrees() ?? []
    for (const wt of localWorktrees) {
      const hostId = normalizeExecutionHostId(wt.hostId) ?? LOCAL_EXECUTION_HOST_ID
      const identity = workspaceIdentityOf(hostId, wt.id)
      if (seen.has(identity)) {
        continue
      }
      seen.add(identity)
      rows.push(wt.hostId === hostId ? wt : { ...wt, hostId })
    }

    if (store?.getFolderWorkspaces) {
      for (const folder of store.getFolderWorkspaces()) {
        const hostId = normalizeExecutionHostId(folder.executionHostId) ?? LOCAL_EXECUTION_HOST_ID
        const key = folderWorkspaceKey(folder.id)
        const identity = workspaceIdentityOf(hostId, key)
        if (seen.has(identity)) {
          continue
        }
        seen.add(identity)
        rows.push(folderWorkspaceToWorktree(folder))
      }
    }

    const pairedSnapshot = deps.getPairedServerRows()?.peekSnapshot()
    const installationIdByStoreKey = new Map<string, string | undefined>([
      [OWN_LINEAGE_STORE_KEY, deps.getOwnInstallationId()]
    ])
    const pairedMetaByIdentity = new Map<
      WorkspaceIdentity,
      {
        workspaceLineage?: WorkspaceLineageEdge | null
        crossStoreParent?: unknown
      }
    >()

    if (pairedSnapshot) {
      for (const server of pairedSnapshot.servers) {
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
          if (seen.has(identity)) {
            continue
          }
          seen.add(identity)
          rows.push(worktreeFromPairedRow(hostId, row))
          pairedMetaByIdentity.set(identity, {
            workspaceLineage: row.workspaceLineage,
            crossStoreParent: row.crossStoreParent
          })
        }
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

    async waitForInitialRows() {
      const producer = deps.getWorkspaceRows()
      if (!producer || producer.resolvedWorktrees() !== null) {
        return
      }
      await producer.ready()
    }
  }
}
