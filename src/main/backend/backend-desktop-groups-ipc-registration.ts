import { observeInstalledBunAotRuntime } from '#shared/runtime/desktop-bun-aot-runtime'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import {
  registerBunAotRuntimeHandlers,
  prepareBunAotRuntimeForBoot,
  startBunAotRuntimeLifecycle
} from '../ipc/bun-aot-runtime'
import { scheduleBunAotPolicyLiveUpdates } from '../bun-runtime/bun-aot-runtime-early-safety'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { FloatingTerminalCwdRequest } from '#shared/ui-chrome/ui-chrome-types'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-group'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerLazyIpcGroup } from '../ipc/lazy-ipc-group'

export function registerFloatingWorkspaceReads(store: Store, ipc: IpcHandleRegistrar): void {
  ipc.handle('app:getFloatingTerminalCwd', async (_event, args?: FloatingTerminalCwdRequest) => {
    const { resolveFloatingTerminalCwd } =
      await import('../workspaces/paths/floating-workspace-directory')
    return resolveFloatingTerminalCwd(store, args)
  })

  ipc.handle('app:getFloatingMarkdownDirectory', async () => {
    const { ensureDefaultFloatingWorkspacePath } =
      await import('../workspaces/paths/floating-workspace-directory')
    return ensureDefaultFloatingWorkspacePath()
  })
}

export function registerBackendDesktopGroups({
  registrar,
  store,
  runtime
}: {
  registrar: IpcHandleRegistrar & { removeHandler?(channel: string): void }
  store: Store
  runtime: OrcaRuntimeService
}): () => void {
  registerFloatingWorkspaceReads(store, registrar)
  registerBunAotRuntimeHandlers(store, registrar, broadcastToAllWindows)
  registerLazyIpcGroup(registrar, ['slackHandOff:redeem'], async (ipc) => {
    const { registerSlackHandOffHandlers } = await import('../ipc/slack-hand-off')
    registerSlackHandOffHandlers(() => runtime.getConnectorCloud(), ipc)
  })
  registerLazyIpcGroup(registrar, ['localhostWorktreeLabels:register'], async (ipc) => {
    const { registerLocalhostWorktreeLabelHandlers } =
      await import('../ipc/ports/localhost-worktree-labels')
    registerLocalhostWorktreeLabelHandlers(store, ipc)
  })
  return () => {
    registrar.removeHandler?.('app:getFloatingTerminalCwd')
    registrar.removeHandler?.('app:getFloatingMarkdownDirectory')
    registrar.removeHandler?.('slackHandOff:redeem')
    registrar.removeHandler?.('localhostWorktreeLabels:register')
  }
}

export async function prepareBackendBunRuntime(
  store: Store,
  publish: (path: string | null, held: boolean) => void
): Promise<void> {
  const app = getAppEnvironment()
  scheduleBunAotPolicyLiveUpdates({
    store,
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged(),
    onWillQuit: (cleanup) => app.onWillQuit(cleanup)
  })
  await prepareBunAotRuntimeForBoot(store)
  app.onWillQuit(observeInstalledBunAotRuntime(publish))
  await startBunAotRuntimeLifecycle(store)
}
