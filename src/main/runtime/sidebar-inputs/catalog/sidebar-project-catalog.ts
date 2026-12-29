import type { MobileProjectSectionCatalog } from '../../../../shared/sidebar-list/catalog/mobile-project-sections-contract'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import {
  buildSidebarProjectCatalog,
  type PairedServerCatalog
} from '../../../../shared/sidebar-list/catalog/sidebar-project-catalog'
import { savedWorkspaceCatalog } from '../../../persistence/profile-save-domains'
import { wslMoveFenceVersion } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { getActiveCanonicalProjectOrder } from '../../../project-order-file/active-canonical-project-order'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  runtimeHiddenRetainedSourceTargetIds,
  runtimeVisibleProjectCatalog
} from '../../workspaces/catalog/runtime-visible-catalog'

export type SidebarProjectCatalogStore = Pick<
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
  canonicalOrderRef: readonly string[]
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
    store.getUI?.(),
    getActiveCanonicalProjectOrder()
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
      canonicalOrderRef: [],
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
  const canonicalOrderRef = getActiveCanonicalProjectOrder()
  if (
    entry.catalog !== null &&
    entry.cachedRevision === entry.revision &&
    entry.wslFenceVersion === wslFence &&
    entry.hiddenKey === hiddenKey &&
    sameServers &&
    entry.canonicalOrderRef === canonicalOrderRef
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
  entry.canonicalOrderRef = canonicalOrderRef
  return catalog
}
