import { defineMethod } from '../../core'
import {
  MOBILE_PROJECT_SECTIONS_METHOD,
  type MobileProjectSectionCatalog
} from '#shared/sidebar-list/catalog/mobile-project-sections-contract'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { readMobileProjectSectionsWithWindow } from '../../../sidebar-inputs/catalog/mobile-project-sections-snapshot'
import { requireSwitchedOn } from '../../../construction/require-sidebar-inputs-enabled'
import {
  readCachedSidebarProjectCatalog,
  readSidebarProjectCatalog,
  withSavedServerProjects
} from '../../../sidebar-inputs/catalog/sidebar-project-catalog'

export const MOBILE_PROJECT_SECTIONS_METHODS = [
  defineMethod({
    name: MOBILE_PROJECT_SECTIONS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    // The desktop window publishes these, so only the desktop can answer.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    // Switch point: for a page that predates the feed's projectCatalog domain, main's own catalog.
    handler: async (_params, { runtime, mobileRelayHosts }) => {
      if (ORCA_SIDEBAR_INPUTS_IS_MAIN) {
        return {
          catalog: readSidebarProjectCatalog(
            runtime.parts.host.requireStore(),
            requireSwitchedOn(runtime.parts.sidebar.pairedServerRows).catalogs()
          )
        }
      }
      type WindowSnapshot = ReturnType<typeof readMobileProjectSectionsWithWindow>
      const isLiveSnapshot = (
        snapshot: WindowSnapshot
      ): snapshot is WindowSnapshot & { catalog: MobileProjectSectionCatalog } =>
        snapshot.catalog !== null &&
        runtime.parts.window.isAuthoritativeWindowLive(snapshot.windowId) !== false
      const snapshot = readMobileProjectSectionsWithWindow()
      const store = runtime.parts.host.peekStore()
      if (!store) {
        return { catalog: snapshot.catalog }
      }
      // Phones keep listing an unreached server's workspaces, so its saved projects must still group them.
      const withUnreachedServers = async (catalog: MobileProjectSectionCatalog) => ({
        catalog: await withSavedServerProjects(
          catalog,
          store,
          async () => (await mobileRelayHosts?.unreachedServerIds().catch(() => [])) ?? []
        )
      })
      // Prefer the authoritative desktop renderer snapshot while its publishing window is still live.
      if (isLiveSnapshot(snapshot)) {
        mobileRelayHosts?.pauseProjectCatalogs?.()
        return withUnreachedServers(snapshot.catalog)
      }
      // Without a live renderer snapshot (startup, closed windows, or headless orca serve), read own store + paired servers.
      const servers = await (mobileRelayHosts
        ?.projectCatalogs(() => {
          if (!isLiveSnapshot(readMobileProjectSectionsWithWindow())) {
            runtime.parts.events.notifyReposChangedForRemoteClients()
          }
        })
        .catch(() => []) ?? Promise.resolve([]))
      // If the renderer published while server catalogs were in flight, prefer its authoritative snapshot.
      const latest = readMobileProjectSectionsWithWindow()
      if (isLiveSnapshot(latest)) {
        mobileRelayHosts?.pauseProjectCatalogs?.()
        return withUnreachedServers(latest.catalog)
      }
      if (servers.length === 0 && latest.catalog !== null) {
        // Retain the last renderer catalog if paired servers are offline or warming while windowless.
        return withUnreachedServers(latest.catalog)
      }
      return withUnreachedServers(readCachedSidebarProjectCatalog(store, servers))
    }
  })
]
