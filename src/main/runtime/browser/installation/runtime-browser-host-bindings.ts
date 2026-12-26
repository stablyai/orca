import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import type { BrowserBackend } from '../../../browser/browser-backend'

/** The host's browser parts: the agent bridge, installed or loaded on first use, and the offscreen backend. */
export class RuntimeBrowserHostBindings {
  offscreenBackend: BrowserBackend | null = null
  private bridge: AgentBrowserBridge | null = null
  private bridgeLoader: (() => Promise<AgentBrowserBridge>) | null = null
  private bridgeLoading: Promise<AgentBrowserBridge | null> | null = null

  get agentBridge(): AgentBrowserBridge | null {
    return this.bridge
  }

  setAgentBridge(bridge: AgentBrowserBridge | null): void {
    this.bridge = bridge
    this.bridgeLoader = null
    this.bridgeLoading = null
  }

  setAgentBridgeLoader(loader: (() => Promise<AgentBrowserBridge>) | null): void {
    this.bridgeLoader = loader
    this.bridgeLoading = null
  }

  ensureAgentBridge(): Promise<AgentBrowserBridge | null> {
    if (this.bridge) {
      return Promise.resolve(this.bridge)
    }
    const loader = this.bridgeLoader
    if (!loader) {
      return Promise.resolve(null)
    }
    if (!this.bridgeLoading) {
      const pending = loader()
        .then((bridge) => {
          this.bridge = bridge
          return bridge
        })
        .catch((error: unknown) => {
          if (this.bridgeLoading === pending) {
            this.bridgeLoading = null
          }
          throw error
        })
      this.bridgeLoading = pending
    }
    return this.bridgeLoading
  }
}
