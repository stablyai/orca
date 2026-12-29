import { MobileProjectSectionsParams } from '#shared/sidebar-list/catalog/project-section-catalog-schema'
import { defineMethod } from '../../core'
import {
  MOBILE_PROJECT_SECTIONS_METHOD,
  type MobileProjectSectionCatalog
} from '../../../../../shared/sidebar-list/catalog/mobile-project-sections-contract'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { readMobileProjectSectionsWithWindow } from '../../../sidebar-inputs/catalog/mobile-project-sections-snapshot'
import { requireSwitchedOn } from '../../../construction/require-sidebar-inputs-enabled'
import {
  readCachedSidebarProjectCatalog,
  readSidebarProjectCatalog
} from '../../../sidebar-inputs/catalog/sidebar-project-catalog'

// A closed window can supply grouping while the relay is warming up, but
// its project registrations are no longer authoritative for shared edits.
function retainedCatalog(catalog: MobileProjectSectionCatalog | null) {
  return catalog && { ...catalog, retainedWindowSnapshot: true }
}

export const MOBILE_PROJECT_SECTIONS_METHODS = [
  defineMethod({
    name: MOBILE_PROJECT_SECTIONS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    // The desktop window publishes these, so only the desktop can answer.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: MobileProjectSectionsParams,
    // Switch point: for a page that predates the feed's projectCatalog domain, main's own catalog.
    handler: async (params, { runtime, mobileRelayHosts }) => {
      if (ORCA_SIDEBAR_INPUTS_IS_MAIN) {
        return {
          catalog: readSidebarProjectCatalog(
            runtime.parts.host.requireStore(),
            requireSwitchedOn(runtime.parts.sidebar.pairedServerRows).catalogs()
          )
        }
      }
      const isLiveSnapshot = (snapshot: ReturnType<typeof readMobileProjectSectionsWithWindow>) =>
        snapshot.catalog !== null &&
        runtime.parts.window.isAuthoritativeWindowLive(snapshot.windowId) !== false
      const snapshot = readMobileProjectSectionsWithWindow()
      // Prefer the authoritative desktop renderer snapshot while its publishing window is still live.
      if (isLiveSnapshot(snapshot)) {
        mobileRelayHosts?.pauseProjectCatalogs?.()
        return { catalog: snapshot.catalog }
      }
      // Without a live renderer snapshot (startup, closed windows, or headless orca serve), read own store + paired servers.
      const store = runtime.parts.host.peekStore()
      if (!store) {
        return { catalog: retainedCatalog(snapshot.catalog) }
      }
      const unconfirmedHosts = params?.workspaceSearch ? new Set<string>() : undefined
      const servers = await (mobileRelayHosts
        ?.projectCatalogs(() => {
          if (!isLiveSnapshot(readMobileProjectSectionsWithWindow())) {
            runtime.parts.events.notifyReposChangedForRemoteClients()
          }
        }, unconfirmedHosts)
        .catch(() => []) ?? Promise.resolve([]))
      // If the renderer published while server catalogs were in flight, prefer its authoritative snapshot.
      const latest = readMobileProjectSectionsWithWindow()
      if (isLiveSnapshot(latest)) {
        mobileRelayHosts?.pauseProjectCatalogs?.()
        return { catalog: latest.catalog }
      }
      if (servers.length === 0 && latest.catalog !== null) {
        return { catalog: retainedCatalog(latest.catalog) }
      }
      const catalog = readCachedSidebarProjectCatalog(store, servers)
      return {
        catalog: unconfirmedHosts?.size
          ? { ...catalog, unconfirmedHosts: [...unconfirmedHosts] }
          : catalog
      }
    }
  })
]
