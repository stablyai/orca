import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { readWorktreeAtRiskLocalFiles } from '../../../git/worktrees/removal/worktree-at-risk-local-files'
import type { WorktreeAtRiskLocalFiles } from '../../../../shared/worktree/removal/at-risk-local-files'
import { getLocalRepoForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { readWorktreeGitUnlessWslStopped } from './wsl-gated-worktree-git-read'
import { DEFAULT_ORCA_YAML_READ_TIMEOUT_MS, loadHooksAsync } from '../../../workspace-hooks/hooks'

/** Delete-preview ignored-file scans; a closed or retargeted preview cancels its queued or running scan. */
export function registerFilesystemGitAtRiskLocalFilesHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  // Request tokens are unique per scan, so these share the sender-scoped status registry.
  const { store, gitStatusCancellations: cancellations } = context
  ipc.handle(
    'git:atRiskLocalFiles',
    async (
      event,
      args: {
        worktreePath: string
        connectionId?: string
        requestToken?: string
      }
    ): Promise<WorktreeAtRiskLocalFiles> => {
      const controller = cancellations.begin(event, args.requestToken)
      try {
        requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
        return await readWorktreeGitUnlessWslStopped(
          store,
          args.worktreePath,
          false,
          async (worktreePath, gitOptions) => {
            const mainCheckoutPath =
              getLocalRepoForRegisteredWorktree(store, args.worktreePath, worktreePath)?.path ??
              null
            // Read cleanup policy from the main checkout so unmerged branch edits cannot weaken protection.
            const extraRegenerablePatterns = mainCheckoutPath
              ? (
                  await loadHooksAsync(mainCheckoutPath, {
                    ...(controller ? { signal: controller.signal } : {}),
                    timeoutMs: DEFAULT_ORCA_YAML_READ_TIMEOUT_MS
                  })
                )?.cleanup?.regenerable
              : undefined
            return readWorktreeAtRiskLocalFiles({
              worktreePath,
              mainCheckoutPath,
              extraRegenerablePatterns,
              gitOptions: controller ? { ...gitOptions, signal: controller.signal } : gitOptions
            })
          }
        )
      } finally {
        cancellations.finish(event, args.requestToken, controller)
      }
    }
  )

  ipc.handle('git:cancelAtRiskLocalFiles', (event, args: { requestToken: string }): void => {
    cancellations.cancel(event, args.requestToken)
  })
}
