import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { awaitWindowsHostGitEnvironmentReady } from '../../../git/command-runner/host-routing/windows-host-git-environment'
import {
  getRemoteCommitUrl,
  getRemoteFileUrl,
  getRemoteRepoLink
} from '../../../git/remotes/repo-remote-queries'
import type { RemoteRepoWebLink } from '../../../../shared/git/remotes/remote-repo-web-link'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import { validateFullGitObjectId } from '../../../filesystem/local-file-io/filesystem-path-containment'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { requireReachableGitRoute } from '../../../providers/execution-host-provider-dispatch'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { readWorktreeGitUnlessWslStopped } from './wsl-gated-worktree-git-read'

export function registerFilesystemGitUrlHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { store } = context
  ipc.handle(
    'git:remoteFileUrl',
    async (
      _event,
      args: {
        worktreePath: string
        relativePath: string
        line: number
        endLine?: number
        connectionId?: string
      }
    ): Promise<string | null> => {
      // Remote URL construction needs the owning SSH host's .git/config.
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      const gitOptions = getLocalGitOptionsForRegisteredWorktree(
        store,
        args.worktreePath,
        worktreePath
      )
      await awaitWindowsHostGitEnvironmentReady({ ...gitOptions, cwd: worktreePath })
      return getRemoteFileUrl(worktreePath, args.relativePath, args.line, args.endLine, gitOptions)
    }
  )

  ipc.handle(
    'git:remoteCommitUrl',
    async (
      _event,
      args: { worktreePath: string; sha: string; connectionId?: string }
    ): Promise<string | null> => {
      const sha = validateFullGitObjectId(args.sha, 'sha')
      // Remote URL construction needs the owning SSH host's .git/config.
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      const worktreePath = await resolveRegisteredWorktreePath(args.worktreePath, store)
      await awaitWindowsHostGitEnvironmentReady({ cwd: worktreePath })
      return getRemoteCommitUrl(worktreePath, sha)
    }
  )

  ipc.handle(
    'git:remoteRepoLink',
    async (
      _event,
      args: { worktreePath: string; connectionId?: string }
    ): Promise<RemoteRepoWebLink | null> => {
      requireReachableGitRoute(getConnectionExecutionHostId(args.connectionId))
      // Looked up when the row menu opens, so it must not boot a stopped WSL distro (E9).
      return readWorktreeGitUnlessWslStopped(
        store,
        args.worktreePath,
        false,
        async (worktreePath, gitOptions) => {
          await awaitWindowsHostGitEnvironmentReady({ ...gitOptions, cwd: worktreePath })
          return getRemoteRepoLink(worktreePath, gitOptions)
        }
      )
    }
  )
}
