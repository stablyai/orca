import {
  DAEMON_MANAGEMENT_BACKEND_IPC_CHANNELS,
  DAEMON_MANAGEMENT_IPC_CHANNELS
} from '#shared/backend/backend-terminal-ipc-channels'
import type { DaemonFolderAccessResetResult } from '../../../daemon/permissions/daemon-folder-access-reset'
import type { DaemonEndpointIdentity } from '../../../daemon/protocol/daemon-hello-protocol'
import { registerLazyIpcGroup, type IpcHandleRegistrar } from '../../lazy-ipc-group'

type LazyDaemonManagementRegistrar = IpcHandleRegistrar & {
  removeHandler?: (channel: string) => void
}

type LazyDaemonManagementOptions = {
  resetFolderAccess?: (
    identity: DaemonEndpointIdentity | null
  ) => Promise<DaemonFolderAccessResetResult>
  backendProviderReady?: Promise<void>
  awaitStartupLaunch?: () => Promise<void>
}

export function registerLazyDaemonManagementHandlers(
  registrar: LazyDaemonManagementRegistrar,
  options: LazyDaemonManagementOptions = {}
): () => void {
  const channels = options.resetFolderAccess
    ? DAEMON_MANAGEMENT_IPC_CHANNELS
    : DAEMON_MANAGEMENT_BACKEND_IPC_CHANNELS
  for (const channel of channels) {
    registrar.removeHandler?.(channel)
  }
  registerLazyIpcGroup(registrar, channels, async (ipc) => {
    const { registerDaemonManagementHandlers } = await import('./pty-management')
    if (options.backendProviderReady) {
      await options.backendProviderReady
    }
    registerDaemonManagementHandlers(ipc, options)
  })
  return () => {
    for (const channel of channels) {
      registrar.removeHandler?.(channel)
    }
  }
}
