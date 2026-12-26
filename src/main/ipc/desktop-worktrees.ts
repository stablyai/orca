import { app, ipcMain, type BrowserWindow } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimeWorktreeLifecycleEvent } from '../runtime/workspaces/lifecycle/worktree-lifecycle-event'
import { createSenderScopedRequestCancellations } from './renderer-requests/sender-scoped-request-cancellation'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'
import { WORKTREE_HANDLER_CHANNELS } from '../../shared/backend/backend-worktree-ipc-channels'
import { registerWorktreeIpc } from './worktrees'
import { registerDetectedWorktreeScanInvalidation } from '../workspaces/catalog/register-detected-worktree-scan-invalidation'
import { registerSparseCheckoutCacheInvalidation } from '../workspaces/catalog/register-sparse-checkout-cache-invalidation'
import type { WorktreeIpcContext } from './worktrees/worktree-ipc-context'
import { createWorktreeRemovalRegistry } from '../workspaces/removal/execution/worktree-removal-coordinator'
import { registerPerforceCopyHandlers } from './worktrees/perforce-copies/register-perforce-copy-handlers'

registerDetectedWorktreeScanInvalidation()

// Registration supplies the current window/store; dispose the previous listener before replacing them.
let disposeSparseCheckoutCacheInvalidation: (() => void) | undefined

const WORKTREE_HOOK_CHECK_CHANNELS = ['hooks:check'] as const
const WORKTREE_HOOK_INSPECTION_CHANNELS = ['hooks:inspectSetupScriptImports'] as const
const WORKTREE_HOOK_FILE_CHANNELS = ['hooks:readIssueCommand', 'hooks:writeIssueCommand'] as const

export function registerWorktreeHandlers(
  mainWindow: BrowserWindow,
  store: Store,
  runtime: OrcaRuntimeService,
  options?: { onWorktreeLifecycle?: (event: RuntimeWorktreeLifecycleEvent) => void }
): void {
  const context: WorktreeIpcContext = {
    mainWindow,
    store,
    runtime,
    ...(options ? { options } : {}),
    detectedWorktreeCancellations: createSenderScopedRequestCancellations(),
    worktreeRemovalsInFlight: createWorktreeRemovalRegistry()
  }

  for (const channel of [
    ...WORKTREE_HANDLER_CHANNELS,
    ...WORKTREE_HOOK_CHECK_CHANNELS,
    ...WORKTREE_HOOK_INSPECTION_CHANNELS,
    ...WORKTREE_HOOK_FILE_CHANNELS,
    'perforce:runCopy'
  ]) {
    ipcMain.removeHandler(channel)
  }

  disposeSparseCheckoutCacheInvalidation?.()
  disposeSparseCheckoutCacheInvalidation = registerSparseCheckoutCacheInvalidation(
    mainWindow,
    store
  )

  registerWorktreeIpc(context, ipcMain, registerLazyIpcHandleGroup, async () => {
    const { windowOfSender } = await import('../window/app-window-registry')
    const { ownerOf, sendToSenderWindow } = await import('../window/app-window-routing')
    return {
      resolveSenderWindow: windowOfSender,
      ownerOf,
      sendToSenderWindow,
      getUserDataPath: () => app.getPath('userData')
    }
  })
  registerPerforceCopyHandlers(context)
  registerLazyIpcHandleGroup(WORKTREE_HOOK_CHECK_CHANNELS, async (ipc) => {
    const { registerWorktreeHookCheckHandler } =
      await import('./hooks/register-worktree-hook-check-handler')
    registerWorktreeHookCheckHandler(context, ipc)
  })
  registerLazyIpcHandleGroup(WORKTREE_HOOK_INSPECTION_CHANNELS, async (ipc) => {
    const { registerWorktreeHookInspectionHandler } =
      await import('./hooks/register-worktree-hook-inspection-handler')
    registerWorktreeHookInspectionHandler(context, ipc)
  })
  registerLazyIpcHandleGroup(WORKTREE_HOOK_FILE_CHANNELS, async (ipc) => {
    const [{ registerWorktreeHookFileHandlers }, { broadcastWhenWslDistroRunning }] =
      await Promise.all([
        import('./hooks/register-worktree-hook-file-handlers'),
        import('./preflight/preflight-wsl-refusal-retry')
      ])
    registerWorktreeHookFileHandlers(context, ipc, broadcastWhenWslDistroRunning)
  })
}
