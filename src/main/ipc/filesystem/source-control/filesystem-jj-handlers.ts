import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { JjRefreshResult, JjWorkspaceState } from '../../../../shared/jj/jj-workspace-state'
import { jjWritesEnabled } from '../../../jj/jj-write-authorization'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  readJjWorkspaceState,
  refreshJjWorkspace,
  type JjWorkspaceRequestOptions
} from '../../../jj/jj-workspace-state-read'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { getLocalGitOptionsForRegisteredWorktree } from '../../../workspaces/execution-host/local-worktree-runtime-options'
import { readWorktreeGitUnlessWslStopped } from './wsl-gated-worktree-git-read'

type WorkspaceArgs = { worktreePath: string; connectionId?: string }

const WSL_UNSUPPORTED: JjWorkspaceState = { kind: 'unverified', reason: 'unsupported-host' }

export function registerFilesystemJjHandlers(
  { store }: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  // jj is not run inside WSL yet. Answer from the registration alone so a WSL distro is never woken.
  const runsInWsl = (worktreePath: string): boolean =>
    isWslUncPath(worktreePath) ||
    Boolean(getLocalGitOptionsForRegisteredWorktree(store, worktreePath, worktreePath).wslDistro)

  const unsupportedHost = (args: WorkspaceArgs): JjWorkspaceState | null => {
    // Host authority first, so an unreachable host is refused the same way as for Git.
    requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
    return runsInWsl(args.worktreePath) ? WSL_UNSUPPORTED : null
  }

  const withWorkspace = <T>(
    args: WorkspaceArgs,
    read: (worktreePath: string, options: JjWorkspaceRequestOptions) => Promise<T>
  ): Promise<T> => {
    requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
    return readWorktreeGitUnlessWslStopped(store, args.worktreePath, false, (worktreePath, git) =>
      read(worktreePath, { gitExec: gitExecFileAsync, wslDistro: git.wslDistro })
    )
  }

  ipc.handle(
    'jj:workspaceState',
    async (_event, args: WorkspaceArgs): Promise<JjWorkspaceState> =>
      unsupportedHost(args) ?? withWorkspace(args, readJjWorkspaceState)
  )

  // Writes to the jj repo, like `jj st` would; a separate channel so a state read can never do so.
  // Only this host's own setting allows it.
  ipc.handle(
    'jj:refreshWorkspace',
    async (_event, args: WorkspaceArgs): Promise<JjRefreshResult> => {
      const unsupported = unsupportedHost(args)
      if (unsupported) {
        return unsupported
      }
      const mayWrite = (): boolean => jjWritesEnabled(() => store.getSettings())
      if (!mayWrite()) {
        return { kind: 'writes-disabled' }
      }
      // Asked again just before jj writes, in case the host turns jj off while this waits.
      return withWorkspace(args, (path, options) =>
        refreshJjWorkspace(path, { ...options, mayWrite })
      )
    }
  )
}
