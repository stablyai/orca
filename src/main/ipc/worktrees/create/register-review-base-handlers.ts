import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { GitHubPrStartPoint, GitLabMrStartPoint } from '#shared/worktree/types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { getRepoRoutingConnectionId } from '#shared/execution-host/execution-host'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  getLocalProjectGhExecOptions,
  getLocalProjectGitExecOptions,
  getWorktreeCreatePrefetchGitOptions
} from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  SSH_GIT_RECONNECT_MESSAGE,
  SshHostNotServedError
} from '../../../providers/ssh-host-not-served-error'
import {
  resolveRepoPrStartPoint,
  type PrStartPointRequest
} from '../../../github/pull-requests/start-points/repo-pr-start-point'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { reviewStartPointFailure } from '#shared/worktree/hosted-review/review-start-point-failure-copy'

export function registerReviewBaseHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  const { store, runtime } = context

  ipc.handle(
    'worktrees:resolvePrBase',
    async (
      _event,
      args: { repoId: string } & PrStartPointRequest
    ): Promise<GitHubPrStartPoint | { error: string }> => {
      const repo = store.getRepo(args.repoId)
      if (!repo) {
        return reviewStartPointFailure('repoNotFound')
      }
      if (isFolderRepo(repo)) {
        return reviewStartPointFailure('folderUnsupported')
      }
      // SSH ownership may exist only in executionHostId.
      const connectionId = getRepoRoutingConnectionId(repo)
      const gitExec = async (args: string[]): Promise<{ stdout: string; stderr: string }> => {
        if (!connectionId) {
          return gitExecFileAsync(args, getLocalProjectGitExecOptions(store, repo))
        }
        throw new SshHostNotServedError(connectionId, SSH_GIT_RECONNECT_MESSAGE)
      }
      const localGhOptions = connectionId
        ? repo.ghAccount
          ? { ghAccount: repo.ghAccount }
          : undefined
        : getLocalProjectGhExecOptions(store, repo)
      const { wslDistro } = connectionId ? {} : getWorktreeCreatePrefetchGitOptions(store, repo)
      return resolveRepoPrStartPoint(repo, args, {
        connectionId,
        wslDistro,
        ghOptions: localGhOptions,
        gitExec,
        gitExecOptions: () => getLocalProjectGitExecOptions(store, repo)
      })
    }
  )

  ipc.handle(
    'worktrees:resolveMrBase',
    async (
      _event,
      args: {
        repoId: string
        mrIid: number
        sourceBranch?: string
        targetBranch?: string
        isCrossRepository?: boolean
        /** The user creating from the MR: it may start a stopped WSL distro. */
        wakeWslDistro?: boolean
      }
    ): Promise<GitLabMrStartPoint | { error: string }> => {
      return runtime.parts.workspaces.resolveManagedMrBase({
        repoSelector: `id:${args.repoId}`,
        mrIid: args.mrIid,
        sourceBranch: args.sourceBranch,
        targetBranch: args.targetBranch,
        isCrossRepository: args.isCrossRepository,
        wakeWslDistro: args.wakeWslDistro
      })
    }
  )
}
