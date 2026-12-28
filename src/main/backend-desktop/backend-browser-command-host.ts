import { browserHostUnavailable } from '../backend/backend-browser-commands'
import { RuntimeBrowserPageRegistry } from '../runtime/browser/client-pages/runtime-browser-page-registry'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import { createAgentBrowserBridgeWithHub } from '../startup/browser-hub-startup'

// Pages and their helper sessions outlive the backend that issued a command.
let commands: Promise<RuntimeBrowserCommands> | undefined

export function loadDesktopBrowserCommands(): Promise<RuntimeBrowserCommands> {
  return (commands ??= Promise.all([
    import('../runtime/browser/commands/browser-commands'),
    createAgentBrowserBridgeWithHub(() => {})
  ])
    .then(([{ RuntimeBrowserCommands }, bridge]) => {
      const pages = new RuntimeBrowserPageRegistry()
      return new RuntimeBrowserCommands({
        getAgentBrowserBridge: () => bridge,
        getRuntimeBrowserPageRegistry: () => pages,
        getOffscreenBrowserBackend: () => null,
        resolveWorkspaceSelector: browserHostUnavailable,
        resolveBrowserWorkspace: browserHostUnavailable,
        resolveBrowserNetworkExecutionHost: browserHostUnavailable,
        getRuntimeId: browserHostUnavailable,
        getBrowserHostLeaseRegistry: browserHostUnavailable,
        getBrowserHostRequestRegistry: browserHostUnavailable,
        getAuthoritativeWindowId: browserHostUnavailable,
        getAvailableAuthoritativeWindowId: browserHostUnavailable,
        notifyBrowserPageList: browserHostUnavailable,
        readBrowserTabBar: browserHostUnavailable
      })
    })
    .catch((error: unknown) => {
      commands = undefined
      throw error
    }))
}
