import { webContents } from 'electron'
import { BACKEND_BROWSER_HOST } from '#shared/backend/backend-runtime-contract'
import { resolveRemoteCliBrowserScopeSelector } from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { mainWindow, fullAppWindows } from '../window/app-window-registry'
import { grabModeOwners } from '../browser/element-grab/browser-grab-mode-admission'
import { browserHostUnavailable } from '../backend/backend-browser-commands'
import type { BrowserHostQuestion } from '../backend/backend-browser-host'
import { RuntimeBrowserPageRegistry } from '../runtime/browser/client-pages/runtime-browser-page-registry'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/commands/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import { BrowserHostLeaseRegistry } from '../runtime/browser-host/leases/browser-host-lease-registry'
import { BrowserHostRequestRegistry } from '../runtime/browser-host/leases/browser-host-request-registry'
import { browserCallLifetime } from '../runtime/rpc/callers/active-call'
import { createAgentBrowserBridgeWithHub } from '../startup/browser-hub-startup'
import { desktopBrowserCall } from './backend-browser-command-handler'
import { notifyBackendBrowserTabsChanged } from './backend-browser-rows'

function current() {
  return desktopBrowserCall.getStore() ?? browserHostUnavailable()
}

type Host = Required<RuntimeBrowserCommandHost>

function ask<K extends BrowserHostQuestion['name']>(
  name: K,
  ...args: Parameters<Host[K]>
): Promise<Awaited<ReturnType<Host[K]>>> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The originating backend answers with the result of this host method.
  return current().control.call(
    BACKEND_BROWSER_HOST,
    { name, args },
    browserCallLifetime()
  ) as Promise<Awaited<ReturnType<Host[K]>>>
}

function resolve(name: 'resolveBrowserWorkspace' | 'resolveWorkspaceSelector', selector: string) {
  const scoped = resolveRemoteCliBrowserScopeSelector(selector)
  if (scoped) {
    return scoped
  }
  const { workspace } = current().snapshot
  if (workspace?.selector !== selector) {
    browserHostUnavailable()
  }
  return workspace.lookup === name && workspace.value
    ? Promise.resolve(workspace.value)
    : ask(name, selector)
}

function availableWindowId() {
  return mainWindow()?.id ?? fullAppWindows().at(0)?.window.id ?? null
}

// Pages and their helper sessions outlive the backend that issued a command.
let bridge: ReturnType<typeof createAgentBrowserBridgeWithHub> | undefined
let commands: Promise<RuntimeBrowserCommands> | undefined

export function ensureDesktopBrowserBridge() {
  return (bridge ??= createAgentBrowserBridgeWithHub(notifyBackendBrowserTabsChanged).catch(
    (error: unknown) => {
      bridge = undefined
      throw error
    }
  ))
}

/** Pages outlive the backend. Every picker it armed goes with it; this app's own windows keep theirs. */
export async function endBackendBrowserGrabs(): Promise<void> {
  const [{ cancelBrowserGrabMode }, agent] = await Promise.all([
    import('../browser/element-grab/browser-grab-mode-sequencer'),
    ensureDesktopBrowserBridge()
  ])
  for (const [pageId, { identity, requestId }] of grabModeOwners) {
    if (identity === 'runtime') {
      const guestId = agent.getRegisteredPageWebContentsId(pageId)
      const guest = guestId === undefined ? null : (webContents.fromId(guestId) ?? null)
      cancelBrowserGrabMode(pageId, () => guest, requestId, identity)
    }
  }
}

export function loadDesktopBrowserCommands(): Promise<RuntimeBrowserCommands> {
  return (commands ??= Promise.all([
    import('../runtime/browser/commands/browser-commands'),
    ensureDesktopBrowserBridge()
  ])
    .then(([{ RuntimeBrowserCommands }, agent]) => {
      const pages = new RuntimeBrowserPageRegistry()
      const requests = new BrowserHostRequestRegistry()
      let leases: BrowserHostLeaseRegistry | undefined
      return new RuntimeBrowserCommands({
        getAgentBrowserBridge: () => agent,
        getRuntimeBrowserPageRegistry: () => pages,
        getOffscreenBrowserBackend: () => null,
        resolveWorkspaceSelector: (selector) => resolve('resolveWorkspaceSelector', selector),
        resolveBrowserWorkspace: (selector) => resolve('resolveBrowserWorkspace', selector),
        resolveBrowserNetworkExecutionHost: (...args) =>
          ask('resolveBrowserNetworkExecutionHost', ...args),
        getRuntimeId: () => current().snapshot.runtimeId,
        getBrowserHostLeaseRegistry: () =>
          (leases ??= new BrowserHostLeaseRegistry({
            authorityRuntimeId: current().snapshot.runtimeId
          })),
        getBrowserHostRequestRegistry: () => requests,
        getAuthoritativeWindowId: () => availableWindowId() ?? browserHostUnavailable(),
        getAvailableAuthoritativeWindowId: availableWindowId,
        ownerWindowKeyForBrowserTarget: (...args) => ask('ownerWindowKeyForBrowserTarget', ...args),
        markHeadlessBrowserSessionTabActive: (...args) =>
          ask('markHeadlessBrowserSessionTabActive', ...args),
        retireRuntimeOwnedBrowserSessionTab: async (...args) =>
          (await ask('retireRuntimeOwnedBrowserSessionTab', ...args)) === true,
        hasStartableBrowserTab: (...args) => ask('hasStartableBrowserTab', ...args),
        notifyBrowserPageList: browserHostUnavailable,
        notifyHeadlessBrowserSessionTabsChanged: notifyBackendBrowserTabsChanged,
        readBrowserPageAnnotations: (id) =>
          current().snapshot.notes?.find(([key]) => key === id)?.[1] ?? [],
        readBrowserTabBar: (id) => {
          const { tabs } = current().snapshot
          return id ? tabs?.filter((tab) => tab.worktreeId === id) : tabs
        }
      })
    })
    .catch((error: unknown) => {
      commands = undefined
      throw error
    }))
}
