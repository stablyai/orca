import {
  hostedAutomation,
  type HostedBrowserBackend
} from '../backend-desktop/backend-hosted-browser'
import { configureBrowserAutomationWhenHubLoads } from './browser-hub-startup'
import { createBackendSavedBrowserTabs } from '../browser/extensions/tabs-and-windows/backend-saved-browser-tabs'
import { onTeamCapabilitiesInvalidated } from '../orca-profiles/cloud-auth/active-team-capabilities'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  isTeamBrowserExtensionsBlocked,
  isTeamBrowserUseBlocked,
  setAgentBrowserUseEnabledResolver
} from '../browser/browser-team-policy'
import type { DesktopBrowserBridgeManager } from '../browser/desktop-browser-bridge/desktop-browser-bridge-manager'
import {
  getConfiguredBrowserExtensionSupport,
  initializeBrowserExtensionSupportIfEnabled,
  setBrowserExtensionSupportPolicy
} from '../browser/extensions/browser-extension-support'
import {
  browserHubNeededFromLocalFiles,
  configureBrowserHubStartup,
  getLoadedBrowserHub,
  isBrowserHubLoading,
  loadBrowserHub
} from '../browser/hub/browser-hub-loader'
import { hasBrowserRoutePartitionMaintenance } from '../browser/routing/partitions/browser-route-partition-files'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createBackendDesktopCoreCalls } from '../ipc/runtime-client/backend-core-calls'
import type { BackendRuntimeControlClient } from '../ipc/runtime-client/backend-runtime-forwarding'
import { getOrcaProfileBrowserSessionMetaFile } from '../orca-profiles/profile-storage-paths'
import {
  areBackendTeamCapabilitiesKnown,
  resetBackendTeamCapabilities,
  whenBackendTeamCapabilitiesReady
} from './backend-team-capabilities'

export type BackendBrowserStartupOptions = {
  orcaProfileId: string
  profileDirectory: string
  nativeSettings: NativeSettingsProjection
  backend: BackendRuntimeControlClient & HostedBrowserBackend
}

export type BackendBrowserStartupHandle = {
  /** Starts loading the hub before first window when local browser metadata already exists. */
  ensureLocalHubStartedBeforeWindow(): Promise<void>
  onSettingsSnapshot(next?: Readonly<Partial<GlobalSettings>>): void
  onBackendConnectionChanged(connected: boolean): void
  dispose(): void
}

/**
 * Configures main's real browser sessions, fail-closed agent browser policy, and restored-tab
 * session warming when the desktop core runs in the backend process.
 */
export function startBackendBrowserStartup(
  options: BackendBrowserStartupOptions
): BackendBrowserStartupHandle {
  const { orcaProfileId, profileDirectory, nativeSettings, backend } = options
  configureBrowserAutomationWhenHubLoads(hostedAutomation(backend))
  const coreCalls = createBackendDesktopCoreCalls(backend)
  const savedBrowserTabs = createBackendSavedBrowserTabs(coreCalls)
  const routeMaintenance = hasBrowserRoutePartitionMaintenance(profileDirectory)
  const localHubNeeded = browserHubNeededFromLocalFiles({
    browserSessionMetaFile: getOrcaProfileBrowserSessionMetaFile(orcaProfileId),
    routeMaintenance
  })

  let confirmedAgentBrowserUseEnabled: boolean | null = null
  let extensionsEnabled: boolean | undefined
  let extensionChange = Promise.resolve()
  let connectionGeneration = 0
  let disposed = false
  let disposeSsh: (() => void) | undefined
  const bridge = createBackendBridgeLifecycle(backend, nativeSettings)

  setAgentBrowserUseEnabledResolver(
    () =>
      areBackendTeamCapabilitiesKnown() &&
      confirmedAgentBrowserUseEnabled === true &&
      nativeSettings.getSettings().agentBrowserUseEnabled === true
  )

  function desiredExtensionSupport(): boolean | undefined {
    if (disposed || !areBackendTeamCapabilitiesKnown() || extensionsEnabled === undefined) {
      return undefined
    }
    return extensionsEnabled && !isTeamBrowserExtensionsBlocked()
  }

  setBrowserExtensionSupportPolicy(() => desiredExtensionSupport() === true)

  async function applyExtensions(attachToOpenPages: boolean): Promise<void> {
    const enabled = desiredExtensionSupport()
    const configured = getConfiguredBrowserExtensionSupport()
    if (enabled === undefined || configured === enabled) {
      return
    }
    if (configured === undefined) {
      await initializeBrowserExtensionSupportIfEnabled({
        enabled,
        attachToOpenPages,
        savedBrowserTabs
      })
    } else {
      const { switchBrowserExtensionSupport } =
        await import('../browser/extensions/browser-extension-startup')
      await switchBrowserExtensionSupport(enabled, () => desiredExtensionSupport() === enabled)
    }
  }

  function syncExtensions(enabled: boolean) {
    if (extensionsEnabled === enabled) {
      return
    }
    extensionsEnabled = enabled
    queueExtensionChange()
  }

  function queueExtensionChange(): void {
    if (!getLoadedBrowserHub() && !isBrowserHubLoading()) {
      return
    }
    // The hub may be starting with this snapshot already. Finish that start before switching.
    extensionChange = extensionChange
      .then(() => loadBrowserHub())
      .then(() => applyExtensions(true))
      .catch(() => console.warn('[browser-extensions] Could not configure browser extensions'))
  }

  const stopFollowingPolicy = onTeamCapabilitiesInvalidated(queueExtensionChange)

  configureBrowserHubStartup({
    orcaProfileId,
    start: async (hub) => {
      const [
        { browserSshTargetIds, setBrowserSshTargets },
        { setHostedSshBrowserRouteFactory },
        { hostedSshRoute }
      ] = await Promise.all([
        import('../browser/routing/local-host-partitions/local-ssh-browser-targets'),
        import('../browser/routing/local-host-partitions/local-ssh-browser-route'),
        import('../backend-desktop/backend-hosted-ssh-route')
      ])
      if (disposed) {
        return
      }
      setBrowserSshTargets(coreCalls)
      setHostedSshBrowserRouteFactory((targetId, onEndpoint) =>
        hostedSshRoute(backend, targetId, {
          onEndpoint,
          onGone: () => {
            void import('../ipc/ssh/ssh-electron-desktop-host')
              .then(({ clearTargetBrowserStorage }) => clearTargetBrowserStorage(targetId))
              .catch((error) =>
                console.warn('[browser] Failed to clear removed SSH storage', error)
              )
          }
        })
      )
      disposeSsh = () => {
        setHostedSshBrowserRouteFactory(undefined)
        setBrowserSshTargets(undefined)
      }
      await whenBackendTeamCapabilitiesReady()
      await applyExtensions(false)
      await hub.initializeBrowserSessionsForApp({
        orcaProfileId,
        profileDirectory,
        allowUnreadKeychain: false,
        routeMaintenance: await routeMaintenance,
        // Fetch current SSH targets from the backend; failing throws so live SSH jars are never swept.
        listLocalSshTargetIds: () => browserSshTargetIds(),
        sweepMissingLocalSshProfiles: true
      })
      hub.browserSiteDisplayController.followZoomSettings(nativeSettings)
      hub.browserManager.setSiteDisplayController(hub.browserSiteDisplayController)
    }
  })

  const warmRestoredBrowserSessions = async (generation: number): Promise<void> => {
    try {
      const startupState = await coreCalls.getBrowserStartupState()
      if (disposed || generation !== connectionGeneration) {
        return
      }
      if (!startupState.hasSavedBrowserTabs && !getLoadedBrowserHub() && !isBrowserHubLoading()) {
        return
      }
      const hub = await loadBrowserHub()
      if (disposed || generation !== connectionGeneration) {
        return
      }
      if (startupState.restoredLocalTabSessions.length > 0) {
        await hub.whenBrowserSessionsReadyForRestoredTabsFromHints(
          startupState.restoredLocalTabSessions
        )
      }
    } catch (error: unknown) {
      if (!disposed && generation === connectionGeneration) {
        console.warn('[browser-session] Failed to warm restored browser sessions:', error)
      }
    }
  }

  return {
    async ensureLocalHubStartedBeforeWindow() {
      if (disposed) {
        return
      }
      if ((await localHubNeeded) && !disposed) {
        void loadBrowserHub().catch((error: unknown) => {
          if (!disposed) {
            console.warn('[browser-hub] Failed to preload browser hub:', error)
          }
        })
      }
    },

    onSettingsSnapshot(next) {
      if (!disposed) {
        const candidate = next ?? nativeSettings.getSettings()
        syncExtensions(candidate.browserExtensionsEnabled !== false)
        confirmedAgentBrowserUseEnabled =
          typeof candidate.agentBrowserUseEnabled === 'boolean'
            ? candidate.agentBrowserUseEnabled
            : null
        if (confirmedAgentBrowserUseEnabled !== null) {
          bridge.onConfirmedSettings()
        }
      }
    },

    onBackendConnectionChanged(connected) {
      if (disposed) {
        return
      }
      connectionGeneration += 1
      savedBrowserTabs.connectionChanged(connected)
      if (!connected) {
        confirmedAgentBrowserUseEnabled = null
        return
      }
      void warmRestoredBrowserSessions(connectionGeneration)
    },

    dispose() {
      if (disposed) {
        return
      }
      disposed = true
      bridge.dispose()
      disposeSsh?.()
      disposeSsh = undefined
      savedBrowserTabs.dispose()
      stopFollowingPolicy()
      setBrowserExtensionSupportPolicy(() => false)
      connectionGeneration += 1
      confirmedAgentBrowserUseEnabled = null
      setAgentBrowserUseEnabledResolver(null)
      resetBackendTeamCapabilities()
    }
  }
}

function createBackendBridgeLifecycle(
  backend: HostedBrowserBackend,
  nativeSettings: NativeSettingsProjection
) {
  let manager: Pick<DesktopBrowserBridgeManager, 'reconcile' | 'dispose'> | undefined
  let starting = false
  let recheck = false
  let confirmedSettings = false
  let disposed = false

  async function sync(): Promise<void> {
    if (disposed || !confirmedSettings) {
      return
    }
    if (manager) {
      manager.reconcile()
      return
    }
    if (starting) {
      recheck = true
      return
    }
    starting = true
    try {
      await whenBackendTeamCapabilitiesReady()
      if (disposed || !areBackendTeamCapabilitiesKnown() || isTeamBrowserUseBlocked()) {
        return
      }
      const { prepareBackendBrowserBridge } = await import('./backend-browser-bridge')
      const install = await prepareBackendBrowserBridge(backend, nativeSettings)
      if (!disposed && areBackendTeamCapabilitiesKnown() && !isTeamBrowserUseBlocked()) {
        manager = install()
      }
    } catch {
      console.warn('[desktop-browser-bridge] Failed to start browser bridge')
    } finally {
      starting = false
      if (recheck && !disposed) {
        recheck = false
        void sync()
      }
    }
  }

  const rulesAllowBridge = () => areBackendTeamCapabilitiesKnown() && !isTeamBrowserUseBlocked()
  let allowed = rulesAllowBridge()
  const stopFollowingPolicy = onTeamCapabilitiesInvalidated(() => {
    const next = rulesAllowBridge()
    if (next !== allowed) {
      allowed = next
      void sync()
    }
  })

  return {
    onConfirmedSettings() {
      if (!confirmedSettings) {
        confirmedSettings = true
        void sync()
      }
    },
    dispose() {
      disposed = true
      stopFollowingPolicy()
      manager?.dispose()
      manager = undefined
    }
  }
}
