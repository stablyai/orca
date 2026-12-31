import {
  AVATAR_GENERATION_IPC_CHANNELS,
  BACKEND_LOCAL_TOOLS_IPC_INVOKE_CHANNELS,
  PREFLIGHT_IPC_CHANNELS
} from '#shared/backend/backend-local-tools-ipc-channels'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import { createDesktopReceipts } from '../ipc/settings/desktop-cli-receipts'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerAgentCliAutoUpdate } from '../ipc/settings/agent-cli-auto-update'
import { registerWslDistroUnregisteredHandler } from '../ipc/wsl/wsl-distro-unregistered-handler'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'

export type RegisterBackendLocalToolsIpcOptions = {
  registrar: Pick<AgentHookIpcRegistrar, 'handle' | 'removeHandler'>
  runtime: OrcaRuntimeService
  store: Store
}

/** Registers agent detection, agent CLI auto-update, avatar generation, and WSL distro check handlers in the desktop backend. */
export function registerBackendLocalToolsIpcHandlers(
  options: RegisterBackendLocalToolsIpcOptions
): () => void {
  const { registrar, runtime, store } = options
  let disposed = false

  registerLazyBackendIpcGroup(registrar, PREFLIGHT_IPC_CHANNELS, async (ipc) => {
    const { registerPreflightHandlers } = await import('../ipc/preflight/preflight')
    registerPreflightHandlers(store, ipc)
  })
  registerLazyBackendIpcGroup(registrar, AVATAR_GENERATION_IPC_CHANNELS, async (ipc) => {
    const { registerAvatarGenerationHandlers } =
      await import('../avatar-generation/avatar-generation-ipc')
    registerAvatarGenerationHandlers(
      () => runtime.parts.host.accounts.getCommitMessageAgentEnvironment(),
      ipc
    )
  })
  registerWslDistroUnregisteredHandler(registrar)
  const disposeAgentCliAutoUpdate = registerAgentCliAutoUpdate(runtime, store, registrar)
  const receipts = createDesktopReceipts(runtime, () =>
    broadcastToAllWindows('agentCliAutoUpdate:receiptsChanged', null)
  )
  registrar.handle('agentCliAutoUpdate:receipts', (_event, action, id, parent) =>
    receipts.handle(action, id, parent)
  )

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    receipts.dispose()
    disposeAgentCliAutoUpdate()
    for (const channel of BACKEND_LOCAL_TOOLS_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
  }
}
