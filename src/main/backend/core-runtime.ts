import type * as desktopPairing from './backend-desktop-pairing'
import type { PluginDesktopCall, createPluginDesktop } from './backend-plugin-desktop'
import type { BackendBootstrap } from '#shared/backend/backend-service-constants'
import type { PluginStartupState } from '../startup/plugin-startup/plugin-startup-state'
import type { RelayNetwork } from '../orcad/orcad-relay'
import type { MobileRelayStatusPublisher } from '#shared/remote-runtime/relay/mobile-relay-status'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import type { DesktopAccountBrowsers } from '../orcad/orcad-orca-account'
import type { OrcaAccountService } from '../orca-profiles/orca-account-service'
import type { BackendTerminalIpcHost } from './backend-terminal-ipc-host'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { startOrcadWithHost } from '../orcad/host-lifecycle/orcad-lifecycle'
import type { OrcadHandle, OrcadOptions } from '../orcad/serve-startup/orcad-start-contract'
import type { AutomationService } from '../automations/automation-service'
import type { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { CodexRuntimeAuthSync } from '../providers/accounts/agent-auth-restart-preservation'
import type { ProviderAccountStatusBarVisibilitySource } from '../providers/accounts/status-bar-usage-policy-sync'
import type { RuntimeAccountServices } from '../runtime/agent-session/environment/runtime-account-services'
import type { StatsCollector } from '../stats/collector'
import type { UsageTelemetryHost } from '../usage/usage-store-host'
import type { OrcadProfileStateAuthoritySelection } from '../orcad/profile-state/orcad-profile-state-telemetry'
import { activateBackendServices, type BackendServiceCleanup } from './service-composition'
import { BackendCoreProfileShutdown } from './core-profile-shutdown'
import type { LegacyWorkerRendererRecoveryOptions } from '../startup/pty-startup/legacy-worker-renderer-recovery'

export type BackendExposedCoreServices = {
  terminalRestore?: LegacyWorkerRendererRecoveryOptions
  awaitStartupLaunch?: () => Promise<void>
  plugins?: PluginStartupState & { desktop: ReturnType<typeof createPluginDesktop> }
  rpc: OrcaRuntimeRpcServer
  orcaAccount: OrcaAccountService
  fenceCloudForRelaunch: () => void
  stats: StatsCollector
  automations: AutomationService
  getAdditionalCodexHomePaths: () => readonly string[]
  codexRuntimeHome?: CodexRuntimeAuthSync | null
  accountServices?: RuntimeAccountServices | null
}

export type BackendCoreHost = {
  desktopTerminal?: BackendTerminalIpcHost['desktopTerminal']
  userDataPath: string
  supervised: boolean
  /** Only a real `orca serve`: this core also runs as the desktop app's backend. */
  startedByOrcaServe?: boolean
  /** The desktop's own profile, which keeps the desktop's defaults; a server's does not get them. */
  desktopProfile?: boolean
  callPluginDesktop?: PluginDesktopCall
  installMobileListeners?(rpc: OrcaRuntimeRpcServer): void
  publishRelayStatus?: MobileRelayStatusPublisher
  windowRestoresTerminals?: boolean
  onRuntimeRpcStartFailure?(failure: { message: string; code: string | null }): void
  elevatedTerminalRestart?: { signal: AbortSignal; confirm: () => Promise<boolean> }
  pluginShortcuts?: BackendBootstrap['pluginShortcuts']
  relayNetwork?: () => RelayNetwork | undefined
  browsers?: DesktopAccountBrowsers
  hasSavedTabWindows?: boolean
  options: OrcadOptions
  agentHookEnv?: 'development' | 'production'
  agentHookEndpointNamespace?: string
  statusBarVisibility?: ProviderAccountStatusBarVisibilitySource
  installDesktopAgentStatusPublisher?(
    agentHookServer: AgentHookServer,
    registerCleanup: (cleanup: BackendServiceCleanup) => void
  ): (runtime: OrcaRuntimeService) => void
  desktopPairing?: typeof desktopPairing
  startDesktopConnections?(
    runtime: OrcaRuntimeService,
    store: Store,
    connectorLifetime: AbortSignal
  ): Promise<void>
  prepareCliLauncher(): Promise<void>
  prepareSecrets(userDataPath: string): Promise<void>
  prepareFirstRunEducation?(
    store: Store,
    authority?: OrcadProfileStateAuthoritySelection
  ): Promise<void> | void
  getUsageTelemetry?(): UsageTelemetryHost | undefined
  getAutomationTelemetryTick?(): (() => unknown) | undefined
  helperRuntime?: {
    beforeDaemonSpawn(): Promise<void>
    prepare(store: Store): Promise<void>
    cancel(): void
  }
  startSkillTransactionRecovery?(): Promise<unknown>
  onPersistenceSaveDelayChanged?(delayed: boolean): void
  onPersistenceFailure?(error: Error): void
  runQuitHandlers(): void
  onProgress?(stage: string): void
  exposeRuntime?(
    runtime: OrcaRuntimeService,
    store: Store,
    services: BackendExposedCoreServices
  ): void
}

export async function startBackendCore(host: BackendCoreHost): Promise<OrcadHandle> {
  const { userDataPath } = host
  let closeObservability = (): Promise<void> => Promise.resolve()
  const profileShutdown = new BackendCoreProfileShutdown()
  const { readiness, instance, stop } = await startOrcadWithHost(
    userDataPath,
    (registerCleanup) =>
      activateBackendServices({
        supervised: host.supervised,
        registerCleanup,
        activate: async (cleanup) => {
          const { activateBackendRuntime } = await import('./core-runtime-activation')
          return activateBackendRuntime(host, cleanup, profileShutdown, (close) => {
            closeObservability = close
          })
        }
      }),
    async () => {
      try {
        host.runQuitHandlers()
      } finally {
        // Close after quit handlers, including failed ones, so their spans reach disk.
        const closing = closeObservability()
        closeObservability = () => Promise.resolve()
        await closing
      }
    },
    profileShutdown.checkpoint
  )
  const version = getAppEnvironment().getVersion()
  return {
    readiness,
    managedStop: { version, runtimeId: readiness.runtimeId, instance },
    stop
  }
}
