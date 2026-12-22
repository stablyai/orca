import type {
  BackendCoreIpcHostSendChannel,
  BackendRuntimeCoreIpcHostParams
} from '../../shared/backend/backend-runtime-contract'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerBackendCatalogIpcHandlers } from './backend-catalog-ipc-registration'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import { registerBackendCoreIpcHandlers } from './backend-core-ipc-registration'
import { registerBackendDesktopStateIpcHandlers } from './backend-desktop-state-ipc-registration'
import { installBackendDesktopSync } from './backend-desktop-sync'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'
import { registerBackendIntegrationIpcHandlers } from './backend-integration-ipc-registration'
import { registerBackendWindowGraphIpcHandlers } from './backend-window-graph-ipc-registration'
import { installBackendWindowHost } from './backend-window-host'
import type { BackendExposedCoreServices } from './core-runtime'
import type { BackendServiceCleanup } from './service-composition'

export type RegisterBackendIpcRowsOptions = {
  userDataPath: string
  coreIpcHost: BackendCoreIpcHost
  runtime: OrcaRuntimeService
  store: Store
  services: BackendExposedCoreServices
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void>
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
  notifyHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
  registerCleanup: (cleanup: BackendServiceCleanup) => void
}

/** Registers every backend-owned desktop IPC row on `coreIpcHost` and returns sender cleanup. */
export function registerBackendIpcRows(
  options: RegisterBackendIpcRowsOptions
): (senderId: number) => void {
  const {
    userDataPath,
    coreIpcHost,
    runtime,
    store,
    services,
    hostSend,
    callHost,
    notifyHost,
    registerCleanup
  } = options
  const hasLiveDesktopRenderer = (): boolean => coreIpcHost.syntheticSenderCount() > 0
  const senderCleanups: ((senderId: number) => void)[] = []
  const ipcOptions = {
    userDataPath,
    registrar: coreIpcHost.registrar,
    runtime,
    store,
    services,
    hasLiveDesktopRenderer,
    hostSend,
    callHost
  }

  registerBackendCoreIpcHandlers({
    ...ipcOptions,
    hostTrash: (path) => callHost({ op: 'trash', path }).then(() => {}),
    onSenderCleanupRegistered: (cb) => {
      senderCleanups.push(cb)
    }
  })
  registerCleanup(registerBackendDesktopStateIpcHandlers(ipcOptions))
  registerCleanup(registerBackendFilesystemIpcHandlers(ipcOptions))
  registerCleanup(registerBackendCatalogIpcHandlers(ipcOptions))
  registerCleanup(registerBackendWindowGraphIpcHandlers(ipcOptions))
  registerCleanup(installBackendDesktopSync(ipcOptions, notifyHost))
  registerCleanup(installBackendWindowHost(ipcOptions).dispose)
  registerBackendIntegrationIpcHandlers({
    ...ipcOptions,
    hasLiveSender: (senderId) => coreIpcHost.hasLiveSender(senderId)
  })

  return (senderId) => {
    for (const cleanup of senderCleanups) {
      cleanup(senderId)
    }
  }
}
