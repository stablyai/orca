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
import type { CachedPairedBotRoster } from '../../bots/paired-bot-rosters'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from '../sidebar-inputs/workspace-rows/workspace-rows-producer'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import type { WindowOwnershipCatalogPort } from './window-ownership-ports'
import { describeWindowClaimTitle, describeWindowClaimTitles } from './window-claim-title'
import { worktreeFromPairedOwnershipRow } from './paired-server-worktree-row'
import { collectLocalBotIdsByHome, hasCatalogBot } from './runtime-window-ownership-bot-catalog'

export type RuntimeWindowOwnershipCatalogDeps = {
  readonly getStore: () => RuntimeStore | null
  readonly getWorkspaceRows: () => WorkspaceRowsProducer | null
  readonly getPairedServerRows: () => PairedServerRowsProducer | null
  readonly getCachedResolvedWorktrees: () => readonly ResolvedWorktree[] | undefined
  readonly refreshResolvedWorktrees?: () => Promise<void>
  readonly getPendingCreatedWorktrees?: () => ReadonlyMap<WorkspaceIdentity, Worktree>
  readonly getOwnInstallationId: () => string | undefined
  readonly areBotsEnabled?: () => boolean
  readonly getPairedBotRosters?: () => readonly CachedPairedBotRoster[]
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

    const localWorktrees =
      deps.getWorkspaceRows()?.resolvedWorktrees() ?? deps.getCachedResolvedWorktrees() ?? []
    const pendingCreated = deps.getPendingCreatedWorktrees?.()
    for (const wt of localWorktrees) {
      const hostId = rowHostOf(wt.hostId)
      const identity = workspaceIdentityOf(hostId, wt.id)
      const pending = pendingCreated?.get(identity)
      // Scan rows stay authoritative once they carry the fresh instanceId; only supersede when a stale scan predates a re-create (Decision 5).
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

  const titleContext = () => ({
    store: deps.getStore(),
    pairedServerRows: deps.getPairedServerRows(),
    pairedBotRosters: deps.getPairedBotRosters?.(),
    collectRows: () => collectUnfilteredRows().rows
  })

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
        archivedWorkspaces,
        existingBotIdsByHome: collectLocalBotIdsByHome(store),
        botsDisabled: deps.areBotsEnabled?.() === false
      }
    },

    hasProject(hostId, repoId) {
      if (
        deps
          .getStore()
          ?.getRepos()
          .some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId)
      ) {
        return true
      }
      return (
        deps
          .getPairedServerRows()
          ?.peekSnapshot()
          ?.servers.some(
            (server) => server.hostId === hostId && server.rows.some((row) => row.repoId === repoId)
          ) ?? false
      )
    },

    hasBot(hostId, homeWorkspaceKey, botId) {
      return hasCatalogBot(
        deps.getStore(),
        deps.areBotsEnabled?.() !== false,
        hostId,
        homeWorkspaceKey,
        botId
      )
    },

    findWorkspaceRow(hostId, workspaceKey) {
      if (workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
        return { exists: hostId === LOCAL_EXECUTION_HOST_ID, isArchived: false, isFloating: true }
      }
      const store = deps.getStore()
      const parsedScope = parseWorkspaceKey(workspaceKey)
      if (parsedScope?.type === 'folder') {
        const folder = store?.getFolderWorkspace?.(parsedScope.folderWorkspaceId)
        if (folder && rowHostOf(folder.executionHostId) === hostId) {
          return { exists: true, isArchived: folder.isArchived === true, isFolder: true }
        }
      }
      for (const row of collectUnfilteredRows().rows) {
        if (rowHostOf(row.hostId) === hostId && row.id === workspaceKey) {
          return { exists: true, isArchived: row.isArchived === true, instanceId: row.instanceId }
        }
      }
      const meta = store?.getWorktreeMetaForHost?.(workspaceKey, hostId)
      return meta
        ? { exists: true, isArchived: meta.isArchived === true, instanceId: meta.instanceId }
        : { exists: false, isArchived: false }
    },

    getMainActiveWorkspace() {
      const session = deps.getStore()?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
      const workspaceKey = getActiveSidebarWorkspaceId(
        session?.activeWorkspaceKey ?? null,
        session?.activeWorktreeId ?? null
      )
      return workspaceKey
        ? { hostId: rowHostOf(session?.activeWorkspaceExecutionHostId), workspaceKey }
        : null
    },

    getMainActiveRepoId() {
      return deps.getStore()?.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)?.activeRepoId ?? null
    },

    describeClaimTitle: (claim, options) =>
      describeWindowClaimTitle({ claim, ...titleContext(), options }),
    describeClaimTitles: (claims, options) =>
      describeWindowClaimTitles({ claims, ...titleContext(), options }),
    async waitForInitialRows() {
      const producer = deps.getWorkspaceRows()
      if (producer) {
        if (producer.resolvedWorktrees() === null) {
          await producer.ready()
        }
        return
      }
      if (deps.getCachedResolvedWorktrees() === undefined) {
        await deps.refreshResolvedWorktrees?.()
      }
    }
  }
}
