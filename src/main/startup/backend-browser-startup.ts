import { BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD } from '#shared/backend/backend-document-ipc'
import { BrowserPageCreationPlacement } from '#shared/browser/client-hosting/browser-client-host-placement'
import { registerPairedRuntimeBrowserNextTabPlacement } from '../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { onTeamCapabilitiesInvalidated } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { createBackendSavedBrowserTabs } from '../browser/extensions/tabs-and-windows/backend-saved-browser-tabs'
import type { DesktopBrowserBridgeManager } from '../browser/desktop-browser-bridge/desktop-browser-bridge-manager'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  isTeamBrowserExtensionsBlocked,
  isTeamBrowserUseBlocked,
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
  const savedBrowserTabs = createBackendSavedBrowserTabs(coreCalls)
  const routeMaintenance = hasBrowserRoutePartitionMaintenance(profileDirectory)
  const localHubNeeded = browserHubNeededFromLocalFiles({
    browserSessionMetaFile: getOrcaProfileBrowserSessionMetaFile(orcaProfileId),
    routeMaintenance
  })

  let confirmedAgentBrowserUseEnabled: boolean | null = null
  let extensionsEnabled: boolean | undefined
  let appliedExtensionsEnabled: boolean | undefined
  let extensionChange = Promise.resolve()
  let connectionGeneration = 0
  let disposed = false
  let manager: Pick<DesktopBrowserBridgeManager, 'reconcile' | 'dispose'> | undefined
  let starting = false
  let hasSettings = false
  async function syncBridge() {
    if (disposed || !hasSettings || starting) {
      return
    }
    if (manager) {
      manager.reconcile()
      return
    }
    starting = true
    try {
      await whenBackendTeamCapabilitiesReady()
      if (disposed || !areBackendTeamCapabilitiesKnown()) {
        return
      }
      const { prepareBackendBrowserBridge } = await import('./backend-browser-bridge')
      const install = await prepareBackendBrowserBridge(nativeSettings)
      if (!disposed && areBackendTeamCapabilitiesKnown()) {
        manager = install()
      }
    } catch {
      console.warn('[desktop-browser-bridge] Failed to start browser bridge')
    } finally {
      starting = false
    }
  }
  registerPairedRuntimeBrowserNextTabPlacement(async (selector) => {
    const result = await backend.readRuntimeControl(
      BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
      {
        channel: 'runtimeEnvironments:prepareBrowserClientHostPlacement',
        senderId: 0,
        args: [{ selector }]
      },
      AbortSignal.timeout(60_000)
    )
    return BrowserPageCreationPlacement.parse(result)
  })

  const offRules = onBrowserPermissionChanged(() => void syncBridge())
  let disposeSsh: (() => void) | undefined

  setAgentBrowserUseEnabledResolver(
    () =>
      areBackendTeamCapabilitiesKnown() &&
      confirmedAgentBrowserUseEnabled === true &&
      nativeSettings.getSettings().agentBrowserUseEnabled === true
  )

  async function applyExtensions(attachToOpenPages: boolean): Promise<void> {
    if (disposed || !areBackendTeamCapabilitiesKnown() || extensionsEnabled === undefined) {
      return
    }
    const enabled = extensionsEnabled && !isTeamBrowserExtensionsBlocked()
    const stillCurrent = () =>
      !disposed &&
      areBackendTeamCapabilitiesKnown() &&
      enabled === (extensionsEnabled && !isTeamBrowserExtensionsBlocked())
    if (appliedExtensionsEnabled === enabled) {
      return
    }
    if (appliedExtensionsEnabled === undefined) {
      const { initializeBrowserExtensionSupportIfEnabled } =
        await import('../browser/extensions/browser-extension-support')
      if (!stillCurrent()) {
        return
      }
      await initializeBrowserExtensionSupportIfEnabled({
        enabled,
        attachToOpenPages,
        savedBrowserTabs
      })
    } else {
      const { switchBrowserExtensionSupport } =
        await import('../browser/extensions/browser-extension-startup')
      if (!stillCurrent()) {
        return
      }
      await switchBrowserExtensionSupport(enabled)
    }
    appliedExtensionsEnabled = enabled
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
      const { installHostedSshBrowserRoutes } =
        await import('../backend-desktop/backend-hosted-ssh-route')
      if (disposed) {
        return
      }
      disposeSsh = installHostedSshBrowserRoutes(coreCalls, async (targetId) => {
        const { clearTargetBrowserStorage } = await import('../ipc/ssh/ssh-electron-desktop-host')
        await clearTargetBrowserStorage(targetId)
      })
      await whenBackendTeamCapabilitiesReady()
      await applyExtensions(false)
      await hub.initializeBrowserSessionsForApp({
        orcaProfileId,
        profileDirectory,
        allowUnreadKeychain: false,
        routeMaintenance: await routeMaintenance,
        // Fetch current SSH targets from the backend; failing throws so live SSH jars are never swept.
        listLocalSshTargetIds: () => coreCalls.listLocalSshTargetIds()
      })
      const [
        { configureBrowserAutomationWhenHubLoads },
        { dispatchHostedPageAutomation },
        { createBrowserAutomationRpc }
      ] = await Promise.all([
        import('./browser-hub-startup'),
        import('../backend-desktop/backend-bridge-commands'),
        import('../core-desktop/browser-automation-rpc')
      ])
      configureBrowserAutomationWhenHubLoads(
        createBrowserAutomationRpc(dispatchHostedPageAutomation)
      )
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
        if (!hasSettings) {
          hasSettings = true
          void syncBridge()
        }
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
      stopFollowingPolicy()
      registerPairedRuntimeBrowserNextTabPlacement(null)
      savedBrowserTabs.dispose()
      offRules()
      manager?.dispose()
      disposeSsh?.()
      connectionGeneration += 1
      confirmedAgentBrowserUseEnabled = null
      setAgentBrowserUseEnabledResolver(null)
      resetBackendTeamCapabilities()
    }
  }
}

function onBrowserPermissionChanged(onChange: () => void): () => void {
  const rulesAllowBridge = () => areBackendTeamCapabilitiesKnown() && !isTeamBrowserUseBlocked()
  let allowed = rulesAllowBridge()
  return onTeamCapabilitiesInvalidated(() => {
    const next = rulesAllowBridge()
    if (next !== allowed) {
      allowed = next
      onChange()
    }
  })
}
