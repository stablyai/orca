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
  registerLazyIpcGroup(registrar, ['memory:getSnapshot'], async (ipc) => {
    const { collectMemorySnapshot } = await import('../memory/collector')
    ipc.handle('memory:getSnapshot', () => collectMemorySnapshot(store))
  })
  registerLazyIpcGroup(registrar, ['memory:readPerfNoticeSignals'], async (ipc) => {
    const { readPerfNoticeSignals } = await import('../perf-notices/perf-notice-signals')
    ipc.handle('memory:readPerfNoticeSignals', () => readPerfNoticeSignals(store))
  })
  registerLazyIpcGroup(registrar, ['slackHandOff:redeem'], async (ipc) => {
    const { registerSlackHandOffHandlers } = await import('../ipc/slack-hand-off')
    registerSlackHandOffHandlers(() => runtime.parts.bots.getConnectorCloud(), ipc)
  })
  registerLazyIpcGroup(registrar, ['localhostWorktreeLabels:register'], async (ipc) => {
    const { registerLocalhostWorktreeLabelHandlers } =
      await import('../ipc/ports/localhost-worktree-labels')
    registerLocalhostWorktreeLabelHandlers(store, ipc)
  })
  return () => {
    registrar.removeHandler?.('memory:getSnapshot')
    registrar.removeHandler?.('memory:readPerfNoticeSignals')
    registrar.removeHandler?.('app:getFloatingTerminalCwd')
    registrar.removeHandler?.('app:getFloatingMarkdownDirectory')
    registrar.removeHandler?.('slackHandOff:redeem')
    registrar.removeHandler?.('localhostWorktreeLabels:register')
  }
}
