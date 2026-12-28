import type { AgentBrowserBridge } from '../browser/agent-browser/agent-browser-bridge'
import type { BrowserClientPageAutomationRpc } from '../browser/client-pages/execution/browser-client-page-automation-runtime'
import type { RuntimeDesktopHostPorts } from '../host/runtime-desktop-host-ports'
import type { PluginStartupHost } from '../startup/plugin-startup/main-process-plugins'
import type { Store } from '../persistence/loading-store/store'
import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import type { UsageWorktreeHistory } from '../usage/worktree-attribution/usage-worktree-history'

export type DesktopCorePaths = {
  userData: string
  home: string
  isPackaged: boolean
}

/** What the composing process supplies: native effects and facts the core cannot own. */
export type DesktopCoreNative = {
  loadPluginStartupHost(): Promise<{ pluginStartupHost: PluginStartupHost }>
  isQuitting(): boolean
  isNativeUpdateInstallUnderWay(): boolean
  isServeMode(): boolean
  servedOrcaProfileId(): string | undefined
  openExternal(url: string): Promise<void>
  /** Power, presence, awake, telemetry and hang observers, started right after removal records load. */
  startObservers(): void
  isOnBatteryPower(): boolean
  subscribeBattery(listener: () => void): () => void
  getWorkingAgentCount(): number
  getMaintenanceActiveWorktreeIds?(): readonly (string | undefined)[]
  startUsageBackend(history: UsageWorktreeHistory): {
    claudeUsage: AutomationUsageClient
    codexUsage: AutomationUsageClient
  }
  desktopHost: RuntimeDesktopHostPorts
  createAgentBrowserBridge(
    onTabsChanged: (worktreeId?: string) => void
  ): Promise<AgentBrowserBridge>
  configureBrowserAutomation(executeRpc: BrowserClientPageAutomationRpc): void
  afterFirstWindowShown(task: () => void, fallbackMs: number): void
  /** Speech warmup, theme sync and theme source, at their place after core's deferred maintenance. */
  startThemeAndSpeech(fallbackMs: number): void
  /** Child-process crash sampling, registered before the duplicate-pane repair await. */
  startCrashObservers(): void
}

export type DesktopCoreComposition = {
  store: Store
  paths: DesktopCorePaths
  native: DesktopCoreNative
  awaitLocalPtyProviderStartup?: () => Promise<void>
  /** Runs at process quit; the composing process decides when that is. */
  registerCleanup: (cleanup: () => void) => void
}
