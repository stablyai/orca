import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  isTeamBrowserExtensionsBlocked,
  setAgentBrowserUseEnabledResolver
} from '../browser/browser-team-policy'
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
  backend: BackendRuntimeControlClient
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
  const coreCalls = createBackendDesktopCoreCalls(backend)
  const routeMaintenance = hasBrowserRoutePartitionMaintenance(profileDirectory)
  const localHubNeeded = browserHubNeededFromLocalFiles({
    browserSessionMetaFile: getOrcaProfileBrowserSessionMetaFile(orcaProfileId),
    routeMaintenance
  })

  let confirmedAgentBrowserUseEnabled: boolean | null = null
  let extensionsEnabled: boolean | undefined
  let connectionGeneration = 0
  let disposed = false

  setAgentBrowserUseEnabledResolver(
    () =>
      areBackendTeamCapabilitiesKnown() &&
      confirmedAgentBrowserUseEnabled === true &&
      nativeSettings.getSettings().agentBrowserUseEnabled === true
  )

  function syncExtensions(enabled: boolean) {
    if (extensionsEnabled === enabled) {
      return
    }
    extensionsEnabled = enabled
    if (!getLoadedBrowserHub() && !isBrowserHubLoading()) {
      return
    }
    void loadBrowserHub()
      .then(async () => {
        if (disposed || !areBackendTeamCapabilitiesKnown() || extensionsEnabled !== enabled) {
          return
        }
        const { switchBrowserExtensionSupport } =
          await import('../browser/extensions/browser-extension-startup')
        if (!disposed && extensionsEnabled === enabled) {
          await switchBrowserExtensionSupport(enabled && !isTeamBrowserExtensionsBlocked())
        }
      })
      .catch(() => console.warn('[browser-extensions] Could not switch browser extension support'))
  }

  configureBrowserHubStartup({
    orcaProfileId,
    start: async (hub) => {
      await whenBackendTeamCapabilitiesReady()
      if (areBackendTeamCapabilitiesKnown() && extensionsEnabled !== undefined) {
        const { initializeBrowserExtensionSupportIfEnabled } =
          await import('../browser/extensions/browser-extension-support')
        await initializeBrowserExtensionSupportIfEnabled({
          enabled: extensionsEnabled && !isTeamBrowserExtensionsBlocked()
        })
      }
      await hub.initializeBrowserSessionsForApp({
        orcaProfileId,
        profileDirectory,
        allowUnreadKeychain: false,
        routeMaintenance: await routeMaintenance,
        // Fetch current SSH targets from the backend; failing throws so live SSH jars are never swept.
        listLocalSshTargetIds: () => coreCalls.listLocalSshTargetIds()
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
      }
    },

    onBackendConnectionChanged(connected) {
      if (disposed) {
        return
      }
      connectionGeneration += 1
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
      connectionGeneration += 1
      confirmedAgentBrowserUseEnabled = null
      setAgentBrowserUseEnabledResolver(null)
      resetBackendTeamCapabilities()
    }
  }
}
