import { app, type MessagePortMain, type UtilityProcess } from 'electron'
import {
  createDesktopOwnerWatchServer,
  readDesktopOwnerIdentity,
  type DesktopOwnerWatchHandle
} from '../backend/backend-desktop-owner-watch'
import {
  backendBootstrapRequirements,
  type BackendBootstrap,
  type BackendSupervisorRole
} from '../../shared/backend/backend-service-contract'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../shared/backend/desktop-core-owner-switch'
import { mainProcessState } from '../startup/main-process-state'
import { resolvedWslHostsGate } from '../wsl/host-lifecycle/wsl-host-gate'

export let capturedBootstrap: BackendBootstrap | undefined
// Only the first runtime child of this app launch counts toward onboarding settlement.
let desktopLaunchHandedOff = false

/** Capture at the same pre-name-change phase as the former usage path initializers. */
export function captureBackendBootstrap(): void {
  const role: BackendSupervisorRole = ORCA_DESKTOP_CORE_OWNER_IS_BACKEND ? 'runtime' : 'usage'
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
  role?: BackendSupervisorRole
): () => void {
  let ownerWatch: DesktopOwnerWatchHandle | undefined
  let closed = false
  void Promise.all([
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
    const req = role ? backendBootstrapRequirements(role) : undefined
    const countsDesktopLaunch = role === 'runtime' && !desktopLaunchHandedOff
    if (countsDesktopLaunch) {
      desktopLaunchHandedOff = true
    }
    child.postMessage(
      {
        type: 'bootstrap',
        config: capturedBootstrap && {
          ...capturedBootstrap,
          ...req,
          desktopOwner: owner,
          ...(role === 'runtime' ? { countsDesktopLaunch } : {}),
          // Resolved by now: main awaits the gate before it starts any backend.
          ...(role === 'runtime' ? { wslHostsGate: resolvedWslHostsGate() } : {})
        }
      },
      [port]
    )
  })
  return () => ((closed = true), ownerWatch?.close(), (ownerWatch = undefined))
}
