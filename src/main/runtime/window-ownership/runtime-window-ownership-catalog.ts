import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { splitWorktreeId } from '#shared/worktree/id'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  projectIdentityOf,
  workspaceIdentityOf,
  type ProjectIdentity,
  type WorkspaceIdentity
} from '#shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  getActiveSidebarWorkspaceId,
  workspaceKeyOfRow
} from '#shared/workspace/identity/workspace-scope'
import { buildCrossStoreLineageViewOfRows } from '#shared/worktree/lineage/cross-store-lineage-resolution'
import { folderLineageEdgeOf } from '#shared/worktree/lineage/folder-lineage-parents'
import type { Worktree } from '#shared/worktree/types'
import type { CachedPairedBotRoster } from '../../bots/hosts/paired-bot-rosters'
import { readAllWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from '../sidebar-inputs/workspace-rows/workspace-rows-producer'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import type { WindowOwnershipCatalogPort } from './window-ownership-ports'
import { describeWindowClaimTitle, describeWindowClaimTitles } from './window-claim-title'
import type { RemoteServerCatalogLookup } from '../workspace-layout/remote-server-layout-types'
import {
  collectLocalBotGroupHomes,
  collectLocalBotIdsByHome,
  createCatalogBotLookup,
  type CatalogBotGroupRef
} from './runtime-window-ownership-bot-catalog'
import {
  collectUnfilteredCatalogRows,
  findCatalogWorkspaceRow,
  indexCatalogRowsByIdentity,
  lookupCatalogWorkspaceRow,
  rowHostOf,
  type WindowMembershipScan
} from './runtime-window-ownership-catalog-rows'

export type RuntimeWindowOwnershipCatalogDeps = {
  readonly membershipScan?: WindowMembershipScan
  readonly getStore: () => RuntimeStore | null
  readonly getWorkspaceRows: () => WorkspaceRowsProducer | null
  readonly getPairedServerRows: () => PairedServerRowsProducer | null
  readonly getRuntimeEnvironmentName?: (environmentId: string) => string | undefined
  readonly getRemoteServerLayouts?: () => RemoteServerCatalogLookup | null
  readonly getCachedResolvedWorktrees: () => readonly ResolvedWorktree[] | undefined
  readonly hasCurrentResolvedWorktrees: () => boolean
  readonly refreshResolvedWorktrees?: () => Promise<unknown>
  readonly getPendingCreatedWorktrees?: () => ReadonlyMap<WorkspaceIdentity, Worktree>
  readonly getOwnInstallationId: () => string | undefined
  readonly areBotsEnabled?: () => boolean
  readonly getPairedBotRosters?: () => readonly CachedPairedBotRoster[]
  readonly getLocalBotGroups?: () => readonly CatalogBotGroupRef[]
}

export function createRuntimeWindowOwnershipCatalog(
  deps: RuntimeWindowOwnershipCatalogDeps
): WindowOwnershipCatalogPort {
  const titleContext = () => ({
    store: deps.getStore(),
    pairedServerRows: deps.getPairedServerRows(),
    getRuntimeEnvironmentName: deps.getRuntimeEnvironmentName,
    pairedBotRosters: deps.getPairedBotRosters?.(),
    getLocalBotGroups: deps.areBotsEnabled?.() === false ? undefined : deps.getLocalBotGroups,
    collectRows: () => collectUnfilteredCatalogRows(deps).rows
  })

  return {
    getMembershipInput() {
      const {
        store,
        rows,
        installationIdByStoreKey,
        pairedMetaByIdentity,
        initialRowsAvailable,
        unavailableWorktrees,
        pairedSnapshot
      } = collectUnfilteredCatalogRows(deps, deps.membershipScan)
      const lineageById = store?.getAllWorktreeLineage() ?? {}
      const ownCrossStore = store?.getAllCrossStoreWorkspaceLineage() ?? {}
      const ownWorkspaceLineage = store?.getAllWorkspaceLineage() ?? {}
      const pairedMetaOf = (row: Worktree) =>
        pairedMetaByIdentity.get(workspaceIdentityOf(rowHostOf(row.hostId), row.id))
      const ownOf = <T>(map: Record<string, T>, id: string): T | undefined =>
        map[workspaceKeyOfRow(id)]
      const crossStoreLineage = buildCrossStoreLineageViewOfRows(
        rows,
        (row) => {
          const paired = pairedMetaOf(row)
          return paired ? paired.crossStoreParent : ownOf(ownCrossStore, row.id)
        },
        installationIdByStoreKey
      )
      let liveHosts: Set<string> | undefined
      let registered: Set<ProjectIdentity> | undefined
      return {
        isListed(identity) {
          const hostId = getExecutionHostIdFromWorktreeHostIdentity(identity)
          if (!hostId) {
            return false
          }
          if (parseExecutionHostId(hostId)?.kind === 'runtime') {
            liveHosts ??= new Set(
              pairedSnapshot?.servers
                .filter((s) => s.freshness === 'live' && !s.truncated)
                .map((s) => s.hostId)
            )
            return liveHosts.has(hostId)
          }
          const key = getWorktreeIdFromHostIdentity(identity)
          if (parseWorkspaceKey(key)?.type === 'folder') {
            return true
          }
          const repoId = splitWorktreeId(key)?.repoId
          if (!repoId || !store) {
            return false
          }
          registered ??= new Set(
            store.getRepos().map((repo) => projectIdentityOf(getRepoExecutionHostId(repo), repo.id))
          )
          return (
            !registered.has(projectIdentityOf(hostId, repoId)) ||
            deps
              .getWorkspaceRows()
              ?.scannedRepoKeys()
              ?.has(getRepoHostIdentityForParts(repoId, hostId)) === true
          )
        },
        rows,
        initialRowsAvailable,
        unavailableWorktrees,
        listServerWorkspaces: () => deps.getRemoteServerLayouts?.()?.listWorkspaces() ?? [],
        lineageById,
        crossStoreLineage,
        folderRecordOf: (row) => {
          const paired = pairedMetaOf(row)
          return folderLineageEdgeOf(
            (paired ? paired.workspaceLineage : ownOf(ownWorkspaceLineage, row.id)) ?? null,
            row.instanceId
          )
        }
      }
    },

    getRestoreCatalogSnapshot() {
      const store = deps.getStore()
      const registeredProjects = new Set<ProjectIdentity>()
      const existingFolderWorkspaces = new Set<WorkspaceIdentity>()
      const knownInstanceIdByWorkspace = new Map<WorkspaceIdentity, string>()
      const archivedWorkspaces = new Set<WorkspaceIdentity>()
      const migratedLocalWorktreeIds = new Map<string, string>()

      if (store) {
        const repoHostIds = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
        for (const repo of store.getRepos()) {
          const hostId = getRepoExecutionHostId(repo)
          registeredProjects.add(projectIdentityOf(hostId, repo.id))
          repoHostIds.add(hostId)
        }
        for (const folder of store.getFolderWorkspaces()) {
          const identity = workspaceIdentityOf(
            rowHostOf(folder.executionHostId),
            folderWorkspaceKey(folder.id)
          )
          existingFolderWorkspaces.add(identity)
          if (folder.isArchived) {
            archivedWorkspaces.add(identity)
          }
        }
        for (const hostId of repoHostIds) {
          const metaByWorktreeId = readAllWorktreeMetaForHost(store, hostId)
          for (const [worktreeId, meta] of Object.entries(metaByWorktreeId)) {
            const identity = workspaceIdentityOf(hostId, worktreeId)
            if (meta.isArchived) {
              archivedWorkspaces.add(identity)
            }
            if (meta.instanceId) {
              knownInstanceIdByWorkspace.set(identity, meta.instanceId)
            }
            if (hostId === LOCAL_EXECUTION_HOST_ID && meta.priorWorktreeIds?.length) {
              for (const priorId of meta.priorWorktreeIds) {
                if (
                  !priorId ||
                  priorId === worktreeId ||
                  Object.hasOwn(metaByWorktreeId, priorId) ||
                  existingFolderWorkspaces.has(
                    workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, priorId)
                  )
                ) {
                  continue
                }
                const existingTarget = migratedLocalWorktreeIds.get(priorId)
                if (
                  existingTarget === undefined ||
                  (!meta.isArchived &&
                    archivedWorkspaces.has(
                      workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, existingTarget)
                    ))
                ) {
                  migratedLocalWorktreeIds.set(priorId, worktreeId)
                }
              }
            }
          }
        }
      }

      const { rows } = collectUnfilteredCatalogRows(deps)
      for (const row of rows) {
        const identity = workspaceIdentityOf(rowHostOf(row.hostId), row.id)
        if (row.instanceId) {
          knownInstanceIdByWorkspace.set(identity, row.instanceId)
        }
        if (row.isArchived) {
          archivedWorkspaces.add(identity)
        }
      }

      const botsDisabled = deps.areBotsEnabled?.() === false
      return {
        registeredProjects,
        existingFolderWorkspaces,
        knownInstanceIdByWorkspace,
        archivedWorkspaces,
        existingBotIdsByHome: botsDisabled
          ? new Map()
          : collectLocalBotIdsByHome(store, deps.getLocalBotGroups?.()),
        existingBotGroupHomes: botsDisabled ? undefined : collectLocalBotGroupHomes(store),
        ...(migratedLocalWorktreeIds.size > 0 ? { migratedLocalWorktreeIds } : {}),
        botsDisabled
      }
    },

    hasProject(hostId, repoId) {
      const store = deps.getStore()
      const servers = deps.getPairedServerRows()?.peekSnapshot()?.servers
      return Boolean(
        store?.getRepos().some((r) => r.id === repoId && getRepoExecutionHostId(r) === hostId) ||
        servers?.some((s) => s.hostId === hostId && s.rows.some((r) => r.repoId === repoId)) ||
        deps.getRemoteServerLayouts?.()?.hasWorkspaceForRepo(hostId, repoId)
      )
    },

    ...createCatalogBotLookup(deps),

    findWorkspaceRow: (hostId, workspaceKey) =>
      lookupCatalogWorkspaceRow(deps, hostId, workspaceKey, () =>
        findCatalogWorkspaceRow(deps, hostId, workspaceKey)
      ),

    createWorkspaceRowLookup() {
      let rowsByIdentity: ReadonlyMap<WorkspaceIdentity, Worktree> | null = null
      return (hostId, workspaceKey) =>
        lookupCatalogWorkspaceRow(deps, hostId, workspaceKey, (identity) => {
          rowsByIdentity ??= indexCatalogRowsByIdentity(collectUnfilteredCatalogRows(deps).rows)
          return rowsByIdentity.get(identity)
        })
    },

    getMainActiveWorkspace() {
      const session = deps.getStore()?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
      const workspaceKey = getActiveSidebarWorkspaceId(
        session?.activeWorkspaceKey ?? null,
        session?.activeWorktreeId ?? null
      )
      return workspaceKey
        ? { hostId: rowHostOf(session?.activeWorkspaceExecutionHostId), workspaceKey }
        : null
    },

    getMainActiveRepoId: () =>
      deps.getStore()?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).activeRepoId ?? null,
    describeClaimTitle: (claim, options) =>
      describeWindowClaimTitle({ claim, ...titleContext(), options }),
    describeClaimTitles: (claims, options) =>
      describeWindowClaimTitles({ claims, ...titleContext(), options }),
    async waitForInitialRows() {
      const producer = deps.getWorkspaceRows()
      if (producer) {
        if (producer.resolvedWorktrees() === null) {
          await producer.ready()
          if (producer.resolvedWorktrees() === null) {
            throw new Error('Initial workspace rows unavailable')
          }
        }
      } else if (!deps.hasCurrentResolvedWorktrees()) {
        await deps.refreshResolvedWorktrees?.()
      }
    }
  }
}
