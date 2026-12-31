import { WORKSPACE_PORT_ADVERTISED_URL_CHANGED_CHANNEL } from '#shared/backend/backend-terminal-ipc-channels'
import type {
  BackendCoreIpcHostSendChannel,
  BackendRuntimeCoreIpcHostParams
} from '#shared/backend/backend-runtime-contract'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerLazyWorkspacePortHandlers } from '../ipc/ports/lazy-workspace-ports-handlers'
import { registerLazyDaemonManagementHandlers } from '../ipc/pty/ipc/lazy-pty-management-ipc'
import type { Store } from '../persistence/loading-store/store'
import type { MacFolderAccessPromptResult } from '../daemon/permissions/daemon-folder-access-reset-flow'

export { registerHeadlessPtyRuntime } from '../ipc/pty/register-headless-runtime'

function parsePromptResult(raw: unknown): MacFolderAccessPromptResult {
  if (typeof raw !== 'object' || raw === null || !('status' in raw)) {
    return { status: 'unsupported' }
  }
  if (raw.status === 'unsupported' || raw.status === 'reset_failed') {
    return { status: raw.status }
  }
  if (raw.status === 'prompted' && 'prompted' in raw && typeof raw.prompted === 'boolean') {
    return { status: 'prompted', prompted: raw.prompted }
  }
  return { status: 'unsupported' }
}

/**
 * Registers backend-owned daemon management and workspace port IPC handlers lazily.
 */
export function registerBackendTerminalServiceIpcHandlers(options: {
  registrar: Pick<AgentHookIpcRegistrar, 'handle' | 'removeHandler'>
  store: Store
  desktopPid?: number
  services: { awaitStartupLaunch?: () => Promise<void> }
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void>
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}): () => void {
  const { registrar, store, desktopPid, hostSend, callHost } = options
  let disposed = false

  const disposeDaemonManagement = registerLazyDaemonManagementHandlers(registrar, {
    backendProviderReady: options.services.awaitStartupLaunch?.(),
    awaitStartupLaunch: options.services.awaitStartupLaunch,
    async resetFolderAccess(identity) {
      const { resetDaemonFolderAccess } =
        await import('../daemon/permissions/daemon-folder-access-reset-flow')
      return resetDaemonFolderAccess(identity, async (cwdClass, canonicalPath) => {
        try {
          return parsePromptResult(
            await callHost({ op: 'resetMacFolderAccess', cwdClass, canonicalPath })
          )
        } catch {
          // Never replay a system prompt after losing its reply.
          return { status: 'unsupported' }
        }
      })
    }
  })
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
