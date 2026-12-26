import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  getRepoDialableSshTargetId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import { joinWorktreeRelativePath } from '../../runtime/files/paths/runtime-relative-paths'
import {
  isRepoCommandKind,
  type RepoCommandKind
} from '../../../shared/workspace-setup/repo-command-kind'
import {
  getRepoCommandRelativePath,
  readIssueCommandUnlessWslStopped,
  writeIssueCommandUnlessWslStopped
} from '../../workspace-hooks/issue-command-file'
import { resolveRepoForExecutionHost } from '../../workspaces/removal/repo-host-ownership'
import type { WorktreeIpcContext } from '../worktrees/worktree-ipc-context'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'

/** Route private command overrides to the owning host without changing shared hook settings. */
export function registerWorktreeHookFileHandlers(
  context: Pick<WorktreeIpcContext, 'store'>,
  ipc: IpcHandleRegistrar,
  broadcastWhenWslDistroRunning?: (distro: string, key: string) => void
): void {
  const { store } = context

  ipc.handle(
    'hooks:readIssueCommand',
    async (
      _event,
      args: {
        repoId: string
        hostId?: ExecutionHostId
        wakeWslDistro?: boolean
        kind?: RepoCommandKind
      }
    ) => {
      const kind = isRepoCommandKind(args.kind) ? args.kind : 'issue'
      const repo = resolveRepoForExecutionHost(store, args.repoId, args.hostId)
      if (!repo || isFolderRepo(repo)) {
        return {
          status: 'ok',
          localContent: null,
          sharedContent: null,
          effectiveContent: null,
          localFilePath: '',
          source: 'none' as const
        }
      }
      const connectionId = getRepoDialableSshTargetId(repo)
      if (connectionId) {
        return {
          status: 'error',
          localContent: null,
          sharedContent: null,
          effectiveContent: null,
          localFilePath: joinWorktreeRelativePath(repo.path, getRepoCommandRelativePath(kind)),
          source: 'none' as const
        }
      }
      // Settings renders read this; only a launch (`wakeWslDistro`) may start a stopped distro.
      const result = await readIssueCommandUnlessWslStopped(
        repo.path,
        {
          wakeWslDistro: args.wakeWslDistro,
          gitOptions: () => getLocalProjectWorktreeGitOptions(store, repo)
        },
        kind
      )
      if (result.refusedWslDistro) {
        // The Settings editor re-reads on this signal instead of staying read-only (#35778's pattern).
        broadcastWhenWslDistroRunning?.(result.refusedWslDistro, `${kind}-command:${repo.id}`)
      }
      return result
    }
  )

  ipc.handle(
    'hooks:writeIssueCommand',
    async (
      _event,
      args: {
        repoId: string
        content: string
        hostId?: ExecutionHostId
        wakeWslDistro?: boolean
        kind?: RepoCommandKind
      }
    ) => {
      const kind = isRepoCommandKind(args.kind) ? args.kind : 'issue'
      const repo = resolveRepoForExecutionHost(store, args.repoId, args.hostId)
      if (!repo || isFolderRepo(repo)) {
        return
      }
      assertWslMoveRepoWritable(store, repo)
      if (getRepoDialableSshTargetId(repo)) {
        throw new Error('Remote filesystem unavailable. Reconnect the SSH target before retrying.')
      }
      await writeIssueCommandUnlessWslStopped(
        repo.path,
        args.content,
        () => getLocalProjectWorktreeGitOptions(store, repo),
        { wakeWslDistro: args.wakeWslDistro },
        kind
      )
    }
  )
}
