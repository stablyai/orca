import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import {
  getAllWorktreeMetaForHost,
  listAllWorktreeMetaEntries
} from '../../../persistence/loading-store/worktree-metadata/worktree-host-meta-projection'
import { captureNativeLocalWorktreeMetadataScanExpectation } from '../../../persistence/tracking-repos/local-worktree-metadata-scan-expectation'
import type { RuntimeStore } from '../runtime-store-contract'
import { fillMissing } from './store-fake-members'

export type CatalogReads = Pick<
  RuntimeStore,
  | 'getRepo'
  | 'getRepoForHost'
  | 'getRepoRegistrations'
  | 'getFolderWorkspace'
  | 'getFolderWorkspaces'
  | 'getAllWorktreeMetaForHost'
  | 'listAllWorktreeMetaEntries'
  | 'getWorktreeMetaForHost'
  | 'peekWorktreeMetaForHost'
  | 'getWorktreeLineage'
  | 'getAllWorktreeLineage'
  | 'getWorkspaceLineage'
  | 'getAllWorkspaceLineage'
  | 'getCrossStoreWorkspaceLineage'
  | 'getAllCrossStoreWorkspaceLineage'
  | 'listAutomations'
  | 'listAutomationRuns'
  | 'isAutomationStorageUnverified'
  | 'getBots'
  | 'getBotsIncludingPending'
  | 'getBotsWithHome'
  | 'getWorkspaceMetadataCursor'
  | 'captureNativeLocalWorktreeMetadataScanExpectation'
>
type CatalogRows = Pick<RuntimeStore, 'getRepos' | 'getWorktreeMeta' | 'getAllWorktreeMeta'>

const NO_ROWS: CatalogRows = {
  getRepos: () => [],
  getWorktreeMeta: () => undefined,
  getAllWorktreeMeta: () => ({})
}

/** Gives a store fake the catalog reads it lacks, answered from the rows it does stub as the Store would. */
export function withCatalogReads<T extends object>(fake: T): T & CatalogReads {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fillMissing below supplies every member of the returned type; a fake read by one of them stubs its rows.
  const store = fake as T & CatalogReads & CatalogRows
  const allMeta = () => ({ state: { worktreeMeta: store.getAllWorktreeMeta() } })
  const metaForHost = (worktreeId: string, hostId: ExecutionHostId) => {
    const meta = store.getWorktreeMeta(worktreeId)
    return meta?.hostId && meta.hostId !== hostId ? undefined : meta
  }
  const reads: CatalogReads = {
    getRepo: (id) => store.getRepos().find((repo) => repo.id === id),
    getRepoForHost: (id, hostId) =>
      store.getRepos().find((repo) => repo.id === id && getRepoExecutionHostId(repo) === hostId),
    getRepoRegistrations: (id) => store.getRepos().filter((repo) => repo.id === id),
    getFolderWorkspaces: () => [],
    getFolderWorkspace: (id) => store.getFolderWorkspaces().find((folder) => folder.id === id),
    getAllWorktreeMetaForHost: (hostId, repoId) =>
      getAllWorktreeMetaForHost(allMeta(), hostId, repoId),
    listAllWorktreeMetaEntries: () => listAllWorktreeMetaEntries(allMeta()),
    getWorktreeMetaForHost: metaForHost,
    peekWorktreeMetaForHost: metaForHost,
    getAllWorktreeLineage: () => ({}),
    getWorktreeLineage: (id) => store.getAllWorktreeLineage()[id],
    getAllWorkspaceLineage: () => ({}),
    getWorkspaceLineage: (key) => store.getAllWorkspaceLineage()[key],
    getAllCrossStoreWorkspaceLineage: () => ({}),
    getCrossStoreWorkspaceLineage: (key) => store.getAllCrossStoreWorkspaceLineage()[key],
    listAutomations: () => [],
    listAutomationRuns: () => [],
    isAutomationStorageUnverified: () => false,
    getBots: () => [],
    getBotsIncludingPending: () => store.getBots(),
    getBotsWithHome: () => store.getBotsIncludingPending(),
    getWorkspaceMetadataCursor: () => ({ epoch: 'fake', seq: 0 }),
    captureNativeLocalWorktreeMetadataScanExpectation: (repo) =>
      captureNativeLocalWorktreeMetadataScanExpectation(
        {
          ...getDefaultPersistedState('/home/test'),
          repos: store.getRepos(),
          worktreeMeta: store.getAllWorktreeMeta()
        },
        repo
      )
  }
  fillMissing(store, { ...NO_ROWS, ...reads })
  return store
}
