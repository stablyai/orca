import type { PluginDesktopCall, createPluginDesktop } from './backend-plugin-desktop'
import type { BackendBootstrap } from '#shared/backend/backend-service-constants'
import type { PluginStartupState } from '../startup/plugin-startup/plugin-startup-state'
import type { MobileRelayStatusPublisher } from '#shared/remote-runtime/relay/mobile-relay-status'
import type { OrcaRuntimeRpcServer } from '../runtime/rpc/server/runtime-rpc'
import type { RelayNetwork } from '../orcad/orcad-relay'
import type { DesktopAccountBrowsers } from '../orcad/orcad-orca-account'
import type { OrcaAccountService } from '../orca-profiles/orca-account-service'
import type { createDesktopPairing } from './backend-desktop-pairing'
import type { BackendTerminalIpcHost } from './backend-terminal-ipc-host'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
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

export type BackendExposedCoreServices = {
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
  /** Desktop only: a server's new profile must not gain a project folder. */
  initializeHomeWorkspace?: boolean
  /** The desktop's own profile, which keeps the desktop's defaults; a server's does not get them. */
  desktopProfile?: boolean
  callPluginDesktop?: PluginDesktopCall
  windowRestoresTerminals?: boolean
  pluginShortcuts?: BackendBootstrap['pluginShortcuts']
  elevatedTerminalRestart?: { signal: AbortSignal; confirm: () => Promise<boolean> }
  onRuntimeRpcStartFailure?(failure: { message: string; code: string | null }): void
  installMobileListeners?(rpc: OrcaRuntimeRpcServer): void
  publishRelayStatus?: MobileRelayStatusPublisher
  relayNetwork?: () => RelayNetwork | undefined
  browsers?: DesktopAccountBrowsers
  options: OrcadOptions
  agentHookEnv?: 'development' | 'production'
  agentHookEndpointNamespace?: string
  statusBarVisibility?: ProviderAccountStatusBarVisibilitySource
  installDesktopAgentStatusPublisher?(
    agentHookServer: AgentHookServer,
    registerCleanup: (cleanup: BackendServiceCleanup) => void
  ): (runtime: OrcaRuntimeService) => void
  desktopPairing?: ReturnType<typeof createDesktopPairing>
  startDesktopConnections?(
    runtime: OrcaRuntimeService,
    store: Store,
    connectorLifetime: AbortSignal
  ): Promise<void>
  helperRuntime?: {
    macosLoginSessionWatch: boolean
    beforeDaemonSpawn(): Promise<void>
    prepare(store: Store): Promise<void>
    cancel(): void
  }
  prepareCliLauncher(): Promise<void>
  prepareSecrets(userDataPath: string): Promise<void>
  prepareFirstRunEducation?(
    store: Store,
    authority?: OrcadProfileStateAuthoritySelection
  ): Promise<void> | void
  getUsageTelemetry?(): UsageTelemetryHost | undefined
  getAutomationTelemetryTick?(): (() => unknown) | undefined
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
