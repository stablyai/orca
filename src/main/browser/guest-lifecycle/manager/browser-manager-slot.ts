import type { AgentBrowserBridge } from '../../agent-browser/agent-browser-bridge'
import type { BrowserCertificateTrustController } from '../../certificate-trust/browser-certificate-trust-controller'
import type { BrowserManager } from './browser-manager'

let instance: BrowserManager | null = null
let certificateTrustController: BrowserCertificateTrustController | null = null
let agentBrowserBridgeRef: AgentBrowserBridge | null = null
const pendingConfig = new Map<string, (manager: BrowserManager) => void>()

export function setAgentBrowserBridgeRef(bridge: AgentBrowserBridge | null): void {
  agentBrowserBridgeRef = bridge
}

export function getAgentBrowserBridgeRef(): AgentBrowserBridge | null {
  return agentBrowserBridgeRef
}

export function registerBrowserManager(
  manager: BrowserManager,
  certTrust?: BrowserCertificateTrustController
): void {
  instance = manager
  certificateTrustController = certTrust ?? null
  for (const apply of pendingConfig.values()) {
    apply(manager)
  }
  pendingConfig.clear()
}

export function getLoadedBrowserManager(): BrowserManager | null {
  return instance
}

export function getLoadedBrowserCertificateTrustController(): BrowserCertificateTrustController | null {
  return certificateTrustController
}

export async function loadBrowserManager(): Promise<BrowserManager> {
  if (instance) {
    return instance
  }
  const { browserManager } = await import('./browser-manager')
  return browserManager
}

/** Applies configuration immediately when `browserManager` is loaded, or queues it until first load. */
export function configureBrowserManager(
  key: string,
  apply: (manager: BrowserManager) => void
): void {
  if (instance) {
    apply(instance)
    return
  }
  pendingConfig.set(key, apply)
}

export function clearPendingBrowserManagerConfig(key: string): void {
  pendingConfig.delete(key)
}

/** Attaches guest policies synchronously when loaded; otherwise fails closed until `browserManager` loads. */
export function attachBrowserGuestPoliciesWithFallback(
  guest: Electron.WebContents,
  popupOwner?: Parameters<BrowserManager['attachGuestPolicies']>[1],
  options?: Parameters<BrowserManager['attachGuestPolicies']>[2]
): void {
  if (instance) {
    instance.attachGuestPolicies(guest, popupOwner, options)
    return
  }
  guest.setWindowOpenHandler(() => ({ action: 'deny' }))
  void loadBrowserManager().then((manager) => {
    if (!guest.isDestroyed()) {
      manager.attachGuestPolicies(guest, popupOwner, options)
    }
  })
}
