import { WORKSPACE_PORT_ADVERTISED_URL_CHANGED_CHANNEL } from '#shared/backend/backend-terminal-ipc-channels'
import type {
  BackendCoreIpcHostSendChannel,
  BackendRuntimeCoreIpcHostParams
} from '#shared/backend/backend-runtime-contract'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerLazyWorkspacePortHandlers } from '../ipc/ports/lazy-workspace-ports-handlers'
import { registerLazyDaemonManagementHandlers } from '../ipc/pty/ipc/lazy-pty-management-ipc'
import type { Store } from '../persistence/loading-store/store'
import { createBackendFolderAccessReset } from './backend-folder-access-reset'

/**
 * Registers backend-owned daemon management and workspace port IPC handlers lazily.
 */
export function registerBackendTerminalServiceIpcHandlers(options: {
  registrar: Pick<AgentHookIpcRegistrar, 'handle' | 'removeHandler'>
  store: Store
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void>
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}): () => void {
  const { registrar, store, hostSend, callHost } = options
  let disposed = false

  const disposeDaemonManagement = registerLazyDaemonManagementHandlers(registrar, {
    resetFolderAccess: createBackendFolderAccessReset(callHost)
  })
  const disposeWorkspacePorts = registerLazyWorkspacePortHandlers(store, registrar, {
    broadcast: (event) => {
      if (disposed) {
        return
      }
      void hostSend(null, WORKSPACE_PORT_ADVERTISED_URL_CHANGED_CHANNEL, [event]).catch(() => {})
    }
  })

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    disposeWorkspacePorts()
    disposeDaemonManagement()
  }
}
