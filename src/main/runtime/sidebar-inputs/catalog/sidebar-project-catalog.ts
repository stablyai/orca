import type { MobileProjectSectionCatalog } from '#shared/sidebar-list/catalog/mobile-project-sections-contract'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { savedHostRepoCatalogSnapshot } from '#shared/execution-host/host-repo-catalog-snapshot'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import {
  buildSidebarProjectCatalog,
  type PairedServerCatalog
} from '#shared/sidebar-list/catalog/sidebar-project-catalog'
import { savedWorkspaceCatalog } from '../../../persistence/profile-save-domains'
import { wslMoveFenceVersion } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  runtimeHiddenRetainedSourceTargetIds,
  runtimeVisibleProjectCatalog
} from '../../workspaces/catalog/runtime-visible-catalog'

type SidebarProjectCatalogStore = Pick<
  RuntimeStore,
  | 'getRepos'
  | 'getProjects'
  | 'getProjectGroups'
  | 'getProjectGroup'
  | 'getFolderWorkspace'
  | 'getFolderWorkspaces'
  | 'getSshTargets'
  | 'getProjectHostSetups'
> &
  Partial<Pick<RuntimeStore, 'onStateWritten' | 'onUIChanged'>> & {
    getUI?: () => Pick<PersistedUIState, 'manualRepoOrder' | 'projectOrderBy'>
  }

type OwnCatalogCacheEntry = {
  revision: number
  cachedRevision: number
  wslFenceVersion: number
  hiddenKey: string
  servers: readonly PairedServerCatalog[]
  catalog: MobileProjectSectionCatalog | null
}

const EMPTY_SERVERS: readonly PairedServerCatalog[] = []
const ownCatalogCache = new WeakMap<SidebarProjectCatalogStore, OwnCatalogCacheEntry>()

/** This host's store as clients may list it, with its paired servers' catalogs. */
export function readSidebarProjectCatalog(
  store: SidebarProjectCatalogStore,
  servers: readonly PairedServerCatalog[],
  precomputedHiddenTargets?: readonly string[]
): MobileProjectSectionCatalog {
  const { repos, projectGroups, setups } = runtimeVisibleProjectCatalog(
    store,
    precomputedHiddenTargets
  )
  return buildSidebarProjectCatalog(
    {
      repos,
      projectGroups,
      projects: store.getProjects(),
      setups
    },
    servers,
    store.getUI?.()
  )
}

/** Host + paired-server catalog cached until store, UI, fence, or server catalog refs change. */
export function readCachedSidebarProjectCatalog(
  store: SidebarProjectCatalogStore,
  servers: readonly PairedServerCatalog[]
): MobileProjectSectionCatalog {
  const canTrackWrites =
    typeof store.onStateWritten === 'function' &&
    (typeof store.getUI !== 'function' || typeof store.onUIChanged === 'function')
  if (!canTrackWrites) {
    return readSidebarProjectCatalog(store, servers)
  }
  let entry = ownCatalogCache.get(store)
  if (!entry) {
    const created: OwnCatalogCacheEntry = {
      revision: 0,
      cachedRevision: -1,
      wslFenceVersion: -1,
      hiddenKey: '',
      servers: EMPTY_SERVERS,
      catalog: null
    }
    store.onStateWritten?.((domains, options) => {
      if (!options?.onlyExternalConversationLinks && savedWorkspaceCatalog(domains)) {
        created.revision += 1
      }
    })
    store.onUIChanged?.(() => {
      created.revision += 1
    })
    ownCatalogCache.set(store, created)
    entry = created
  }
  const hiddenTargets = runtimeHiddenRetainedSourceTargetIds(store)
  const hiddenKey = hiddenTargets.join('\0')
  const wslFence = wslMoveFenceVersion()
  const sameServers =
    entry.servers.length === servers.length &&
    entry.servers.every((server, index) => server === servers[index])
  if (
    entry.catalog !== null &&
    entry.cachedRevision === entry.revision &&
    entry.wslFenceVersion === wslFence &&
    entry.hiddenKey === hiddenKey &&
    sameServers
  ) {
    return entry.catalog
  }
  const revision = entry.revision
  const catalog = readSidebarProjectCatalog(store, servers, hiddenTargets)
  entry.catalog = catalog
  entry.cachedRevision = revision
  entry.wslFenceVersion = wslFence
  entry.hiddenKey = hiddenKey
  entry.servers = servers.length === 0 ? EMPTY_SERVERS : [...servers]
  return catalog
}

type HostedRow = { id: string; connectionId?: string | null; executionHostId?: string | null }

function rowsMissingFrom<Row extends HostedRow>(
  held: readonly HostedRow[],
  saved: readonly Row[]
): Row[] {
  const key = (row: HostedRow) => `${getRepoExecutionHostId(row)}\0${row.id}`
  const heldKeys = new Set(held.map(key))
  return saved.filter((row) => !heldKeys.has(key(row)))
}

/** After a restart the window holds only an unreached server's open workspaces; its saved list has the rest. */
export async function withSavedServerProjects(
  catalog: MobileProjectSectionCatalog,
  store: Pick<RuntimeStore, 'parts'>,
  unreachedServerIds: () => Promise<readonly string[]>
): Promise<MobileProjectSectionCatalog> {
  const saved = store.parts.hostRepoCatalogSnapshots?.getHostRepoCatalogSnapshots?.() ?? {}
  const missing = Object.entries(saved).flatMap(([environmentId, value]) => {
    const snapshot = savedHostRepoCatalogSnapshot(value)
    const executionHostId = toRuntimeExecutionHostId(environmentId)
    const stamp = <Row>(row: Row) => ({ ...row, executionHostId })
    const repos = rowsMissingFrom(catalog.repos, snapshot?.repos.map(stamp) ?? [])
    const groups = rowsMissingFrom(
      catalog.projectGroups ?? [],
      snapshot?.projectGroups?.map(stamp) ?? []
    )
    return repos.length > 0 || groups.length > 0 ? [{ environmentId, repos, groups }] : []
  })
  // Listing servers reads the registry, so polls that miss nothing skip it.
  if (missing.length === 0) {
    return catalog
  }
  const unreached = new Set(await unreachedServerIds())
  const added = missing.filter(({ environmentId }) => unreached.has(environmentId))
  return {
    ...catalog,
    repos: [...catalog.repos, ...added.flatMap(({ repos }) => repos)],
    projectGroups: [...(catalog.projectGroups ?? []), ...added.flatMap(({ groups }) => groups)]
  }
}
