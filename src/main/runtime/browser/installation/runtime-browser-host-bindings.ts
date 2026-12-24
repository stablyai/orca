import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import type { BrowserBackend } from '../../../browser/browser-backend'
import { browserPopupPageWebContentsId } from '../../../browser/guest-lifecycle/popups/browser-popup-page-id'
import { RuntimeWorkspaceNavigation } from '../../workspaces/startup/runtime-workspace-navigation'
import { getRuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'

export abstract class RuntimeBrowserHostBindings extends RuntimeWorkspaceNavigation {
  private agentBrowserBridgeLoader: (() => Promise<AgentBrowserBridge>) | null = null
  private agentBrowserBridgePromise: Promise<AgentBrowserBridge | null> | null = null

  // Why: browser profiles change in main's session registry, outside runtime methods.
  notifyBrowserProfilesChanged(): void {
    this.notifier?.browserProfilesChanged?.()
    this.emitClientEvent({ type: 'browserProfilesChanged' })
  }

  setAgentBrowserBridge(bridge: AgentBrowserBridge | null): void {
    this.agentBrowserBridge = bridge
    this.agentBrowserBridgeLoader = null
    this.agentBrowserBridgePromise = null
    this.syncLocalPopupConflictDetector()
  }

  setAgentBrowserBridgeLoader(loader: (() => Promise<AgentBrowserBridge>) | null): void {
    this.agentBrowserBridgeLoader = loader
    this.agentBrowserBridgePromise = null
    this.syncLocalPopupConflictDetector()
  }

  getAgentBrowserBridge(): AgentBrowserBridge | null {
    return this.agentBrowserBridge
  }

  ensureAgentBrowserBridge(): Promise<AgentBrowserBridge | null> {
    if (this.agentBrowserBridge) {
      return Promise.resolve(this.agentBrowserBridge)
    }
    const loader = this.agentBrowserBridgeLoader
    if (!loader) {
      return Promise.resolve(null)
    }
    if (!this.agentBrowserBridgePromise) {
      const pending = loader()
        .then((bridge) => {
          this.agentBrowserBridge = bridge
          this.syncLocalPopupConflictDetector()
          return bridge
        })
        .catch((error: unknown) => {
          if (this.agentBrowserBridgePromise === pending) {
            this.agentBrowserBridgePromise = null
          }
          throw error
        })
      this.agentBrowserBridgePromise = pending
    }
    return this.agentBrowserBridgePromise
  }

  setOffscreenBrowserBackend(backend: BrowserBackend | null): void {
    this.offscreenBrowserBackend = backend
    this.syncLocalPopupConflictDetector()
  }

  getOffscreenBrowserBackend(): BrowserBackend | null {
    return this.offscreenBrowserBackend
  }

  private syncLocalPopupConflictDetector(): void {
    const hasLocalEngine = () =>
      Boolean(
        this.agentBrowserBridge || this.agentBrowserBridgeLoader || this.offscreenBrowserBackend
      )
    getRuntimeBrowserPageRegistry(this).setLocalPopupConflictDetector(
      hasLocalEngine()
        ? {
            hasLocalEngine,
            hasLocalPopupId: (browserPageId) => {
              const bridge = this.agentBrowserBridge
              if (!bridge || browserPopupPageWebContentsId(browserPageId) === null) {
                return false
              }
              if (typeof bridge.getRegisteredTabs === 'function') {
                return bridge.getRegisteredTabs().has(browserPageId)
              }
              return typeof bridge.tabList === 'function'
                ? bridge.tabList().tabs.some((tab) => tab.browserPageId === browserPageId)
                : false
            }
          }
        : null
    )
  }
}
