import { webContents } from 'electron'
import { isDeviceRestricted } from '../../shared/orca-profiles/managed-device-policy'
import type { AgentBrowserBridge } from '../browser/agent-browser/agent-browser-bridge'
import type { BrowserClientPageAutomationRpc } from '../browser/client-pages/execution/browser-client-page-automation-runtime'
import {
  browserHubNeededAtStartup,
  configureBrowserHubStartup,
  loadBrowserHub,
  whenBrowserHubLoaded,
  type BrowserHub
} from '../browser/hub/browser-hub-loader'
import { hasBrowserRoutePartitionMaintenance } from '../browser/routing/partitions/browser-route-partition-files'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { getOrcaProfileBrowserSessionMetaFile } from '../orca-profiles/profile-storage-paths'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { mainProcessState as state } from './main-process-state'

/** Configures the hub's profile setup and loads it now only when saved browser state needs it. */
export async function startDesktopBrowserHub(options: {
  orcaProfileId: string
  profileDirectory: string
  nativeSettings: NativeSettingsProjection
  store: Store
}): Promise<void> {
  const { orcaProfileId, profileDirectory, nativeSettings, store } = options
  const routeMaintenance = hasBrowserRoutePartitionMaintenance(profileDirectory)
  configureBrowserHubStartup({
    orcaProfileId,
    start: async (hub) => {
      // Document previews still need the hub, but not browser sessions.
      if (isDeviceRestricted('disableEmbeddedBrowser')) {
        return
      }
      // Desktop webviews and runtime commands share sessions; initialize before either may use them.
      await hub.initializeBrowserSessionsForApp({
        orcaProfileId,
        profileDirectory,
        routeMaintenance: await routeMaintenance,
        // Sweep against current SSH targets or live target cookie jars look orphaned.
        listLocalSshTargetIds: () => {
          const currentStore = state.store
          if (!currentStore) {
            // An empty list would delete every SSH jar; throw to skip sweeping when the store is unavailable.
            throw new Error('ssh target store unavailable at partition sweep')
          }
          return currentStore.getSshTargets().map((target) => target.id)
        }
      })
      hub.browserSiteDisplayController.followZoomSettings(nativeSettings)
      hub.browserManager.setSiteDisplayController(hub.browserSiteDisplayController)
      await hub.whenBrowserSessionsReadyForRestoredTabs(store)
    }
  })
  if (
    !isDeviceRestricted('disableEmbeddedBrowser') &&
    (await browserHubNeededAtStartup({
      savedBrowserTabs: store,
      routeMaintenance,
      browserSessionMetaFile: getOrcaProfileBrowserSessionMetaFile(orcaProfileId),
      isServeMode: state.isServeMode
    }))
  ) {
    await loadBrowserHub()
  }
}

function liveBrowserGuest(hub: BrowserHub, browserPageId: string): Electron.WebContents | null {
  const id = hub.browserManager.getGuestWebContentsId(browserPageId)
  return id === null ? null : (webContents.fromId(id) ?? null)
}

/** Before the hub loads there are no browser guests, rows or profiles to report. */
export function attachRuntimeBrowserHost(runtime: OrcaRuntimeService): void {
  whenBrowserHubLoaded((hub) => {
    const { browserManager, browserSessionRegistry } = hub
    browserManager.setBrowserGuestStateChangedListener((worktreeId) => {
      runtime.notifyMobileSessionTabsChanged(worktreeId)
    })
    // Main writes the rows of what it owns, so a window page's live fields reach them from here.
    browserManager.setWindowPageRowChangedListener((worktreeId) =>
      runtime.windowBrowserPageChanged(worktreeId)
    )
    runtime.setBrowserTabLiveRowReader((tabId, pageId) =>
      hub.readBrowserTabLiveRowFields(
        browserManager,
        (id) => liveBrowserGuest(hub, id),
        tabId,
        pageId
      )
    )
    browserManager.setOffscreenTabOpener(async (request) => {
      const { openOffscreenBrowserPageLink } =
        await import('../runtime/browser/commands/offscreen-browser-page-link')
      return openOffscreenBrowserPageLink(
        (params, caller) => runtime.browserTabCreate(params, caller),
        request
      )
    })
    browserManager.setServerPagePopupPresenter((popup) => {
      void runtime.showServerPagePopupToClient(popup).catch((error: unknown) => {
        console.warn('[browser] could not show a page popup to its client:', error)
      })
    })
    browserSessionRegistry.onProfilesChanged = () => runtime.notifyBrowserProfilesChanged()
  })
}

export async function createAgentBrowserBridgeWithHub(
  onTabsChanged: (worktreeId?: string) => void
): Promise<AgentBrowserBridge> {
  const [hub, { AgentBrowserBridge: Ctor }] = await Promise.all([
    loadBrowserHub(),
    import('../browser/agent-browser/agent-browser-bridge')
  ])
  const bridge = new Ctor(hub.browserManager, { onTabsChanged })
  state.agentBrowserBridge = bridge
  hub.setAgentBrowserBridgeRef(bridge)
  return bridge
}

export function configureBrowserAutomationWhenHubLoads(
  executeRpc: BrowserClientPageAutomationRpc
): void {
  whenBrowserHubLoaded((hub) =>
    hub.configureBrowserClientPageAutomationRuntime({
      browserManager: hub.browserManager,
      getAgentBrowserBridge: () => state.agentBrowserBridge,
      executeRpc
    })
  )
}
