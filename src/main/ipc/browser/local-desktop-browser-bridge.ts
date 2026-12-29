import type { BrowserWindow } from 'electron'
import type { DesktopBrowserBridgeManager } from '../../browser/desktop-browser-bridge/desktop-browser-bridge-manager'
import { getLoadedBrowserHub } from '../../browser/hub/browser-hub-loader'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { setDesktopBrowserBridgeControl } from '../../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
import { persistedStore } from '../../ssh/application/ssh-application-context'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { onTeamFeatureBlockChanged } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  clearDesktopBrowserBridgeUnroutedStatusCache,
  isSshTargetBrowsingRouted,
  syncDesktopBrowserBridgeUnroutedStatuses
} from '../../runtime/desktop-browser-bridge/desktop-browser-bridge-unrouted-sync'
import {
  listDesktopBrowserBridgeCandidates,
  supportsBridge,
  attachDesktopBrowserBridge
} from '../../runtime/desktop-browser-bridge/desktop-browser-bridge-sockets'
import type { DesktopBrowserBridgeHostControlDeps } from './desktop-browser-bridge-host-control'
import { installDesktopBrowserBridge } from './desktop-browser-bridge-wiring'

let manager: DesktopBrowserBridgeManager | null = null
let stopWatchingRoutingSettings: (() => void) | null = null
let stopWatchingTeamPolicy: (() => void) | null = null

export function installLocalDesktopBrowserBridge(options: {
  userDataPath: string
  runtime: OrcaRuntimeService
  getMainWindow: () => BrowserWindow | null
  getConnectionManager: () => Pick<SshConnectionManager, 'getState'> | null
}): void {
  if (manager) {
    manager.reconcile()
    syncDesktopBrowserBridgeUnroutedStatuses(options.getConnectionManager())
    return
  }
  const { userDataPath, runtime, getMainWindow } = options
  const hostControlDeps = (): DesktopBrowserBridgeHostControlDeps => ({
    settings: persistedStore,
    targets: getSshTargetRegistryStore(),
    endHostActivity: (targetId) =>
      getLoadedBrowserHub()?.browserManager.control.endAgentCommandsFromHost(targetId)
  })
  let dispatcher: RpcDispatcher | null = null
  manager = installDesktopBrowserBridge({
    getMainWindow,
    hostControlDeps,
    isRouted: isSshTargetBrowsingRouted,
    sockets: {
      listCandidates: async () =>
        await listDesktopBrowserBridgeCandidates(userDataPath, options.getConnectionManager()),
      supportsBridge: (environmentId) => supportsBridge(userDataPath, environmentId),
      subscribe: (environmentId) => (callbacks) =>
        attachDesktopBrowserBridge(userDataPath, environmentId, callbacks)
    },
    resolvePage: async (page) => {
      const { tabs } = await runtime.browserTabList({})
      return (
        tabs.find((tab) => tab.browserPageId === page)?.browserPageId ??
        tabs.find((tab) => tab.unifiedTabId === page)?.browserPageId ??
        page
      )
    },
    dispatch: async (method, params) => {
      const rpc =
        await import('../../browser/desktop-browser-bridge/desktop-browser-bridge-rpc-dispatcher')
      dispatcher ??= rpc.createDesktopBrowserBridgeRpcDispatcher(runtime)
      return rpc.dispatchDesktopBrowserBridgeRpc(dispatcher, method, params)
    }
  })
  const reconcileAll = (): void => {
    manager?.reconcile()
    syncDesktopBrowserBridgeUnroutedStatuses(options.getConnectionManager())
  }
  // Routing changes must immediately detach hosts and cancel pending commands.
  stopWatchingRoutingSettings?.()
  stopWatchingRoutingSettings =
    persistedStore?.onSettingsChanged?.((updates) => {
      if (
        'browserSshWorkspaceRoutingEnabled' in updates ||
        'browserSshWorkspaceRoutingDisabledTargetIds' in updates
      ) {
        reconcileAll()
      }
    }) ?? null
  stopWatchingTeamPolicy?.()
  stopWatchingTeamPolicy = onTeamFeatureBlockChanged(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.browserUse,
    reconcileAll
  )
  setDesktopBrowserBridgeControl({
    reconcile: reconcileAll,
    resetEnvironment: (environmentId) => {
      manager?.resetEnvironment(environmentId)
      syncDesktopBrowserBridgeUnroutedStatuses(options.getConnectionManager(), environmentId)
    },
    onSharedControlReady: (environmentId) => {
      syncDesktopBrowserBridgeUnroutedStatuses(options.getConnectionManager(), environmentId)
    },
    dispose: disposeDesktopBrowserBridge
  })
  reconcileAll()
}

export function disposeDesktopBrowserBridge(): void {
  stopWatchingRoutingSettings?.()
  stopWatchingRoutingSettings = null
  stopWatchingTeamPolicy?.()
  stopWatchingTeamPolicy = null
  clearDesktopBrowserBridgeUnroutedStatusCache()
  setDesktopBrowserBridgeControl(null)
  manager?.dispose()
  manager = null
}
