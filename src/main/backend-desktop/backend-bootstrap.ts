import { hostedBrowserServers } from './backend-hosted-browser'
import { peekBrowserClientHostId } from '../browser/client-hosts/lifecycle/browser-client-host-id'
import {
  hasPendingElevatedTerminalRestart,
  clearElevatedTerminalRestart
} from '../windows/windows-terminal-restart-request'
import { backendSshHolds } from './backend-ssh-holds'
import type { BackendSupervisorOptions } from './backend-supervisor-state'
import { randomUUID } from 'node:crypto'
import { app, nativeTheme, type MessagePortMain, type UtilityProcess } from 'electron'
import {
  createDesktopOwnerWatchServer,
  readDesktopOwnerIdentity,
  type DesktopOwnerWatchHandle
} from '../backend/backend-desktop-owner-watch'
import {
  backendBootstrapRequirements,
  type BackendBootstrap,
  type BackendSupervisorRole
} from '#shared/backend/backend-service-contract'
import { hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { initializeDesktopCoreOwnerForStartup } from '../startup/desktop-core-owner-store'
import { orcaRootTraceAtEntry } from '../agent-hooks/installation/orca-root-trace'
import { mainProcessState } from '../startup/main-process-state'
import { resolvedWslHostsGate } from '../wsl/host-lifecycle/wsl-host-gate'

export let capturedBootstrap: BackendBootstrap | undefined
// Replacement children retry the same launch until the profile records it.
const desktopLaunchId = randomUUID()
let hasBootstrappedRuntime = false

/** Capture at the same pre-name-change phase as the former usage path initializers. */
export function captureBackendBootstrap(): void {
  const userDataPath = hasAppEnvironment() ? getCanonicalUserDataPath() : app.getPath('userData')
  initializeDesktopCoreOwnerForStartup({
    userDataPath,
    appVersion: app.getVersion(),
    isServeMode: mainProcessState.isServeMode
  })
  const role: BackendSupervisorRole = isDesktopCoreOwnerBackend() ? 'runtime' : 'usage'
  const { services, requiredCapabilities } = backendBootstrapRequirements(role)
  const ns = mainProcessState.devAgentHookEndpointNamespace
  capturedBootstrap = {
    protocol: 1,
    requiredCapabilities,
    services,
    build: app.getVersion(),
    paths: { userData: app.getPath('userData') },
    appPath: app.getAppPath(),
    isPackaged: app.isPackaged,
    ...(ns ? { agentHookEndpointNamespace: ns } : {})
  }
}

/** Carries main's identity, so the backend can tell main's death from a reused pid. */
export function sendBackendBootstrap(
  child: UtilityProcess,
  port: MessagePortMain,
  isCurrent: () => boolean,
  role: BackendSupervisorRole,
  options: BackendSupervisorOptions | undefined,
  onFailure: () => void,
  windowRestoresTerminals: boolean,
  coreReadyAt?: number
): () => void {
  const restartElevatedTerminals =
    role === 'runtime' && !hasBootstrappedRuntime && hasPendingElevatedTerminalRestart()
  if (restartElevatedTerminals) {
    // Consume before the asynchronous owner check, even if this child dies during bootstrap.
    clearElevatedTerminalRestart()
  }
  let ownerWatch: DesktopOwnerWatchHandle | undefined
  let closed = false
  const bootstrap = Promise.all([
    readDesktopOwnerIdentity(),
    role === 'runtime' ? createDesktopOwnerWatchServer() : Promise.resolve(undefined)
  ]).then(([desktopOwner, watchHandle]) => {
    if (closed || !isCurrent()) {
      watchHandle?.close()
      port.close()
      return
    }
    ownerWatch = watchHandle
    const owner =
      desktopOwner && watchHandle
        ? { ...desktopOwner, socketPath: watchHandle.socketPath }
        : desktopOwner
    const req = backendBootstrapRequirements(role)
    const preferredSystemLanguages =
      role === 'runtime' && typeof app.getPreferredSystemLanguages === 'function'
        ? app.getPreferredSystemLanguages().slice(0, 32)
        : undefined
    child.postMessage(
      {
        type: 'bootstrap',
        config: capturedBootstrap && {
          ...capturedBootstrap,
          ...req,
          desktopOwner: owner,
          ...(role === 'runtime'
            ? {
                desktopLaunchId,
                heldBrowserServers: hostedBrowserServers(),
                browserHostClientId: peekBrowserClientHostId() ?? undefined,
                ...(restartElevatedTerminals ? { restartElevatedTerminals } : {}),
                desktopPid: process.pid,
                orcaRootTrace: orcaRootTraceAtEntry(),
                systemPrefersDark: nativeTheme.shouldUseDarkColors,
                terminalViewAttributes: options?.readTerminalViewAttributes?.(),
                windowRestore: options?.readWindowRestore?.(),
                windowRestoresTerminals,
                coreReadyAt,
                sshHolds: backendSshHolds,
                pluginShortcuts: options?.readPluginShortcuts?.()
              }
            : {}),
          ...(role === 'runtime' && hasBootstrappedRuntime ? { backendRestarted: true } : {}),
          ...(preferredSystemLanguages ? { preferredSystemLanguages } : {}),
          // Resolved by now: main awaits the gate before it starts any backend.
          ...(role === 'runtime' ? { wslHostsGate: resolvedWslHostsGate() } : {})
        }
      },
      [port]
    )
    if (role === 'runtime') {
      hasBootstrappedRuntime = true
    }
  })
  void bootstrap.catch(() => {
    ownerWatch?.close()
    ownerWatch = undefined
    port.close()
    if (!closed && isCurrent()) {
      onFailure()
    }
  })
  return () => ((closed = true), ownerWatch?.close(), (ownerWatch = undefined))
}
