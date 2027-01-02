/** Route eligible SSH hosts through their paired orcad connection to this desktop's browser bridge. */
import { createHash } from 'node:crypto'
import path from 'node:path'
import { app, webContents, type BrowserWindow } from 'electron'
import { isHostReachableDocument } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { DesktopBrowserBridgeHostFiles } from '../../browser/desktop-browser-bridge/desktop-browser-bridge-host-files'
import type { DesktopBrowserBridgeExecutorDeps } from '../../browser/desktop-browser-bridge/desktop-browser-bridge-executor'
import { getLoadedBrowserHub, loadBrowserHub } from '../../browser/hub/browser-hub-loader'
import {
  DesktopBrowserBridgeManager,
  type DesktopBrowserBridgeCandidate,
  type DesktopBrowserBridgeManagerDeps
} from '../../browser/desktop-browser-bridge/desktop-browser-bridge-manager'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { getSshTargetRegistryStore } from '../../ssh/targets/ssh-target-registry'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { setDesktopBrowserBridgeControl } from '../../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
import {
  noticeDesktopBrowserBridgeHostControl,
  registerDesktopBrowserBridgeHostControlIpc,
  type DesktopBrowserBridgeHostControlDeps
} from './desktop-browser-bridge-host-control'
import { persistedStore } from '../../ssh/application/ssh-application-context'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { onTeamFeatureBlockChanged } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  attachDesktopBrowserBridge,
  listDesktopBrowserBridgeCandidates,
  supportsDesktopBrowserBridge
} from '../../runtime/desktop-browser-bridge/desktop-browser-bridge-sockets'
import {
  clearDesktopBrowserBridgeUnroutedStatusCache,
  isSshTargetBrowsingRouted,
  syncDesktopBrowserBridgeUnroutedStatuses
} from '../../runtime/desktop-browser-bridge/desktop-browser-bridge-unrouted-sync'

let manager: DesktopBrowserBridgeManager | null = null
// One per host: creating one sweeps its staging, which live transfers still use.
const hostFilesByEnvironmentId = new Map<string, DesktopBrowserBridgeHostFiles>()
const hostLabelByEnvironmentId = new Map<string, string>()

function hostFilesFor(candidate: DesktopBrowserBridgeCandidate): DesktopBrowserBridgeHostFiles {
  const { environmentId } = candidate
  hostLabelByEnvironmentId.set(environmentId, candidate.hostLabel)
  let files = hostFilesByEnvironmentId.get(candidate.environmentId)
  if (!files) {
    const scope = createHash('sha256').update(candidate.environmentId).digest('hex').slice(0, 16)
    files = new DesktopBrowserBridgeHostFiles({
      stagingRoot: path.join(app.getPath('temp'), 'orca-desktop-browser-bridge-files', scope),
      hostLabel: () => hostLabelByEnvironmentId.get(environmentId) ?? candidate.hostLabel
    })
    hostFilesByEnvironmentId.set(candidate.environmentId, files)
  }
  return files
}
let stopWatchingRoutingSettings: (() => void) | null = null
let stopWatchingTeamPolicy: (() => void) | null = null

// Commands drive this desktop's browser, so the hub and executor load with the first one.
async function loadBridgeExecution() {
  const [hub, executor, rendererScope, driven] = await Promise.all([
    loadBrowserHub(),
    import('../../browser/desktop-browser-bridge/desktop-browser-bridge-executor'),
    import('../../browser/desktop-browser-bridge/desktop-browser-bridge-renderer-scope'),
    import('../../browser/desktop-browser-bridge/remote-cli-driven-workspaces')
  ])
  return { hub, executor, rendererScope, driven }
}

function log(message: string): void {
  console.info(`[desktop-browser-bridge] ${message}`)
}

export function createDesktopBrowserBridgeManager(options: {
  getMainWindow: () => BrowserWindow | null
  hostControlDeps: () => DesktopBrowserBridgeHostControlDeps
  isRouted(targetId: string): boolean
  sockets: Pick<
    DesktopBrowserBridgeManagerDeps,
    'listCandidates' | 'canRetryList' | 'supportsBridge' | 'subscribe'
  >
  resolvePage(
    candidate: DesktopBrowserBridgeCandidate,
    page: string,
    signal?: AbortSignal
  ): Promise<string>
  dispatch: DesktopBrowserBridgeExecutorDeps['dispatch']
  passSignalToScope?: boolean
}): DesktopBrowserBridgeManager {
  const { getMainWindow, hostControlDeps } = options
  registerDesktopBrowserBridgeHostControlIpc(hostControlDeps)
  return new DesktopBrowserBridgeManager({
    ...options.sockets,
    execute: async (candidate, request, signal, hostRevoked, host) => {
      const { hub, executor, rendererScope, driven } = await loadBridgeExecution()
      const { browserManager } = hub
      return executor.executeDesktopBrowserBridgeRequest(
        request,
        {
          environmentId: candidate.environmentId,
          targetId: candidate.targetId,
          hostLabel: candidate.hostLabel,
          resolveWorkspace: (scope) =>
            rendererScope.rendererResolveRemoteCliWorkspace(
              getMainWindow,
              {
                environmentId: candidate.environmentId,
                ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
                // The renderer knows tabs, not the popups they open.
                ...(scope.page ? { pageId: browserManager.getOwningTabIdForPage(scope.page) } : {})
              },
              options.passSignalToScope ? signal : undefined
            ),
          resolvePageAlias: async (page) => {
            if (browserManager.getWorktreeIdForTab(page) !== undefined) {
              return page
            }
            return options.resolvePage(
              candidate,
              page,
              options.passSignalToScope ? signal : undefined
            )
          },
          markWorkspaceDriven: (workspaceId) => {
            driven.markRemoteCliDrivenWorkspace(workspaceId)
            noticeDesktopBrowserBridgeHostControl(candidate, getMainWindow, hostControlDeps())
          },
          isHostBrowsingRouted: () => options.isRouted(candidate.targetId),
          isGuestRoutedThroughHost: (webContentsId) => {
            const guest = webContents.fromId(webContentsId)
            return Boolean(
              guest &&
              !guest.isDestroyed() &&
              hub.localSshBrowserTargetIdForSession(guest.session) === candidate.targetId &&
              isHostReachableDocument(guest.getURL())
            )
          },
          worktreeIdForPage: (browserPageId) =>
            browserManager.getWorktreeIdForTab(browserPageId) ?? null,
          dispatch: options.dispatch,
          hostFiles: hostFilesFor(candidate),
          audit: (entry) => log(`audit ${JSON.stringify(entry)}`)
        },
        signal,
        hostRevoked,
        host
      )
    },
    log
  })
}

export function installDesktopBrowserBridge(options: {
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
  manager = createDesktopBrowserBridgeManager({
    getMainWindow,
    hostControlDeps,
    isRouted: isSshTargetBrowsingRouted,
    sockets: {
      listCandidates: async () =>
        await listDesktopBrowserBridgeCandidates(userDataPath, options.getConnectionManager()),
      supportsBridge: (environmentId) => supportsDesktopBrowserBridge(userDataPath, environmentId),
      subscribe: (environmentId) => (callbacks) =>
        attachDesktopBrowserBridge(userDataPath, environmentId, callbacks)
    },
    resolvePage: async (_candidate, page) => {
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
