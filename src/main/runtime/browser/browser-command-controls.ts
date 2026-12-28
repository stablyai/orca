import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getBrowserHostRequestRegistry } from '../browser-host/leases/browser-host-request-registry'
import { RuntimeEdgeCommandController } from '../construction/runtime-edge-command-controller'
import {
  getDesktopBrowserBridgeRegistry,
  peekDesktopBrowserBridgeRegistry
} from '../desktop-browser-bridge/desktop-browser-bridge-registry'
import { resolveRemoteCliBrowserScopeSelector } from '../desktop-browser-bridge/remote-cli-browser-scope'
import { ownedSavedTabs } from '../emulator/emulator-tabs'
import type { RuntimeEmulatorBinding } from '../emulator/runtime-emulator-binding'
import { createRuntimeEmulatorCommandHost } from '../emulator/runtime-emulator-command-host'
import type { CreatedBrowserTabSelection } from '../session-tabs/layout/created-browser-tab-selection'
import { BrowserRpcRouting } from './client-pages/browser-rpc-routing'
import { getRuntimeBrowserPageRegistry } from './client-pages/runtime-browser-page-registry'
import { isSharedBotWorkspace } from './client-pages/server-agent-tab-placement'
import type { RuntimeBrowserCommandHost } from './commands/browser-command-contracts'
import { RuntimeBrowserDriverController } from './driver/runtime-browser-driver-controller'
import { browserNetworkHostForWorktree } from './network/browser-network-host-for-worktree'
import type { RuntimeBrowser, RuntimeBrowserDeps } from './runtime-browser-contract'
import {
  ownsBrowserTabBarWorkspace,
  resolveBrowserHostWorkspaceSelector
} from './tabs/browser-host-workspaces'
import { readSavedBrowserPageAnnotations } from './tabs/browser-tab-annotations'
import { readBrowserTabBar } from './tabs/browser-tab-listing'

/** What the commands ask of the part that owns them. */
type BrowserCommandOwner = Pick<
  RuntimeBrowser,
  'browserHostBindings' | 'hostLeases' | 'ownerWindowKeyForWorkspaceKey' | 'serveBrowserTabs'
> &
  Required<
    Pick<
      RuntimeBrowserCommandHost,
      | 'notifyBrowserPageList'
      | 'ownerWindowKeyForBrowserTarget'
      | 'retireRuntimeOwnedBrowserSessionTab'
    >
  > & {
    readonly emulatorBinding: RuntimeEmulatorBinding
  }

export type BrowserCommandControls = {
  edgeCommands: RuntimeEdgeCommandController
  browserDrivers: RuntimeBrowserDriverController
  browserRpcRouting: BrowserRpcRouting
}

/** Wires the browser, emulator and Jira commands, who drives a page, and which host a page call goes to. */
export function createBrowserCommandControls(
  deps: RuntimeBrowserDeps,
  owner: BrowserCommandOwner
): BrowserCommandControls {
  const { host, window, events } = deps
  const edgeCommands: RuntimeEdgeCommandController = new RuntimeEdgeCommandController({
    jiraHost: {
      getSettings: () => host.requireStore().getSettings(),
      getAgentEnvironment: () => host.accounts.getCommitMessageAgentEnvironment()
    },
    browserHost: createBrowserCommandHost(deps, owner),
    screencast: {
      registerSubscriptionCleanup: (subscriptionId, cleanup, connectionId) =>
        events.subscriptions.register(subscriptionId, cleanup, connectionId),
      cleanupSubscription: (subscriptionId) => events.subscriptions.cleanup(subscriptionId),
      getDriver: (browserPageId) => browserDrivers.get(browserPageId),
      setDriver: (browserPageId, next) => browserDrivers.set(browserPageId, next),
      notifyRemoteViewersChanged: (browserPageId, hasRemoteViewers) =>
        window.notifier?.browserRemoteViewersChanged?.(browserPageId, hasRemoteViewers)
    },
    emulatorHost: createEmulatorHost(deps, owner)
  })
  const browserDrivers = new RuntimeBrowserDriverController({
    notifyChanged: (browserPageId, next) =>
      window.notifier?.browserDriverChanged?.(browserPageId, next),
    screencasts: edgeCommands
  })
  return { edgeCommands, browserDrivers, browserRpcRouting: createRpcRouting(deps, owner) }
}

function createBrowserCommandHost(
  deps: RuntimeBrowserDeps,
  owner: BrowserCommandOwner
): RuntimeBrowserCommandHost {
  const { host, window, catalog, tabs, tabEdits } = deps
  return {
    getRuntimeId: () => host.runtimeId,
    getAgentBrowserBridge: () => owner.browserHostBindings.agentBridge,
    ensureAgentBrowserBridge: () => owner.browserHostBindings.ensureAgentBridge(),
    ...tabBarReads(deps),
    // Creating tabs, unlike page commands, needs a workspace this runtime owns.
    resolveBrowserWorkspace: (selector) =>
      resolveRemoteCliBrowserScopeSelector(selector) ??
      catalog.workspaceSelection.resolveForBrowser(selector),
    getBrowserHostLeaseRegistry: () => owner.hostLeases,
    getBrowserHostRequestRegistry: () => getBrowserHostRequestRegistry(host.key),
    isSharedBrowserWorkspace: (readWorkspace) => isSharedBotWorkspace(host.store, readWorkspace),
    getPairedDeviceName: (pairedDeviceId) => host.pairedDeviceName(pairedDeviceId),
    getRuntimeBrowserPageRegistry: () => getRuntimeBrowserPageRegistry(host.key),
    getDesktopBrowserBridgeUnroutedReason: () =>
      peekDesktopBrowserBridgeRegistry(host.key)?.unroutedReason() ?? null,
    resolveBrowserNetworkExecutionHost: (worktree) => browserNetworkHostForWorktree(host, worktree),
    getAuthoritativeWindowId: () => window.graphAuthority.requireLiveWindowId(),
    getAvailableAuthoritativeWindowId: () => window.graphAuthority.liveWindowId(),
    ownerWindowKeyForBrowserTarget: (target) => owner.ownerWindowKeyForBrowserTarget(target),
    getOffscreenBrowserBackend: () => owner.browserHostBindings.offscreenBackend,
    markHeadlessBrowserSessionTabActive: (
      ...page: Parameters<CreatedBrowserTabSelection['select']>
    ) => tabEdits().markHeadlessBrowserSessionTabActive(...page),
    notifyBrowserDefaultProfileSet: () =>
      deps.events.emitClientEvent({ type: 'browserProfilesChanged', defaultProfileSet: true }),
    notifyBrowserProfileDeleted: (profileId) =>
      // A generic list refresh lets older clients write an unrelated saved default to orcad.
      deps.events.emitClientEvent({ type: 'browserProfileDeleted', deletedProfileId: profileId }),
    notifyHeadlessBrowserSessionTabsChanged: (worktreeId) =>
      tabs().notifyMobileSessionTabsChanged(worktreeId),
    notifyBrowserPageList: (page) => owner.notifyBrowserPageList(page),
    readBrowserPageAnnotations: (browserPageId) =>
      readSavedBrowserPageAnnotations(host.store, browserPageId),
    retireRuntimeOwnedBrowserSessionTab: (worktreeId, browserPageId) =>
      owner.retireRuntimeOwnedBrowserSessionTab(worktreeId, browserPageId),
    serveBrowserTabs: owner.serveBrowserTabs
  }
}

/** How a page command and a page's route both find a workspace and the tabs its bar shows. */
function tabBarReads({
  host,
  catalog,
  tabs
}: RuntimeBrowserDeps): Pick<
  Required<RuntimeBrowserCommandHost>,
  'readBrowserTabBar' | 'resolveWorkspaceSelector'
> {
  return {
    resolveWorkspaceSelector: (selector) =>
      resolveBrowserHostWorkspaceSelector(
        selector,
        (known) => catalog.resolveWorkspaceSelector(known),
        tabs().mobileSessionTabsByWorktree
      ),
    readBrowserTabBar: (worktreeId) =>
      readBrowserTabBar(tabs().mobileSessionTabsByWorktree, worktreeId, (id) =>
        ownsBrowserTabBarWorkspace(host.store, id)
      )
  }
}

function createRpcRouting(
  deps: RuntimeBrowserDeps,
  { browserHostBindings, hostLeases, notifyBrowserPageList }: BrowserCommandOwner
): BrowserRpcRouting {
  const { host, window, catalog } = deps
  return new BrowserRpcRouting({
    key: host.key,
    pages: getRuntimeBrowserPageRegistry(host.key),
    leases: hostLeases,
    notifyPageList: notifyBrowserPageList,
    getDesktopBridge: () => getDesktopBrowserBridgeRegistry(host.service),
    pageAliases: {
      getAgentBrowserBridge: () => browserHostBindings.agentBridge,
      getRuntimeBrowserPageRegistry: () => getRuntimeBrowserPageRegistry(host.key),
      ...tabBarReads(deps)
    },
    resolveWorkspace: (selector) => catalog.workspaceSelection.resolveForBrowser(selector),
    resolveExecutionHost: (worktree) => browserNetworkHostForWorktree(host, worktree),
    showsPagesHere: () =>
      window.hasAuthoritativeWindow() || Boolean(browserHostBindings.offscreenBackend)
  })
}

function createEmulatorHost(
  { window, host, catalog, events, layout, queries }: RuntimeBrowserDeps,
  { emulatorBinding, ownerWindowKeyForWorkspaceKey }: BrowserCommandOwner
): ReturnType<typeof createRuntimeEmulatorCommandHost> {
  const { workspaceSelection } = catalog
  return createRuntimeEmulatorCommandHost({
    getEmulatorBridge: () => emulatorBinding.get(),
    ensureEmulatorBridge: () => emulatorBinding.ensure(),
    resolveEmulatorWorkspaceId: (selector) => workspaceSelection.resolveEmulatorId(selector),
    resolveEmulatorCleanupWorkspaceId: async (selector) =>
      folderKeyOf(selector) ?? workspaceSelection.resolveEmulatorId(selector),
    getAuthoritativeWindowId: () => window.graphAuthority.requireLiveWindowId(),
    ownerWindowKeyForWorkspace: (worktreeId) => ownerWindowKeyForWorkspaceKey(worktreeId),
    getNotifier: () => window.notifier,
    getEmulatorTabs: () => ({
      savedTabs: () => ownedSavedTabs(host.requireStore()),
      applyLayoutCommand: (command) => layout().applyLayoutCommand(command),
      terminalTab: (handle) => queries().showTerminal(handle)
    }),
    onConnectionClosed: (key, cleanup, id) => events.subscriptions.register(key, cleanup, id),
    getStore: () => host.requireStore()
  })
}

/** A folder that is already gone resolves to nothing, but its emulator still has to be found. */
function folderKeyOf(selector: string): string | null {
  const parsed = parseWorkspaceKey(selector.startsWith('id:') ? selector.slice(3) : selector)
  return parsed?.type === 'folder' ? folderWorkspaceKey(parsed.folderWorkspaceId) : null
}
