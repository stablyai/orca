import { WORKSPACE_PORT_ADVERTISED_URL_CHANGED_CHANNEL } from '#shared/backend/backend-terminal-ipc-channels'
import type { BackendCoreIpcHostSendChannel } from '#shared/backend/backend-runtime-contract'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerLazyWorkspacePortHandlers } from '../ipc/ports/lazy-workspace-ports-handlers'
import { registerLazyDaemonManagementHandlers } from '../ipc/pty/ipc/lazy-pty-management-ipc'
import type { Store } from '../persistence/loading-store/store'

/**
 * Registers backend-owned daemon management and workspace port IPC handlers lazily.
 * Leaves macOS `pty:management:resetFolderAccess` unanswered for main to own in a later stage.
 */
export function registerBackendTerminalServiceIpcHandlers(options: {
  registrar: Pick<AgentHookIpcRegistrar, 'handle' | 'removeHandler'>
  store: Store
  desktopPid?: number
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void>
}): () => void {
  const { registrar, store, desktopPid, hostSend } = options
  let disposed = false

  const disposeDaemonManagement = registerLazyDaemonManagementHandlers(registrar)
  const disposeWorkspacePorts = registerLazyWorkspacePortHandlers(store, registrar, {
    protectedPids: desktopPid !== undefined ? [desktopPid] : undefined,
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
