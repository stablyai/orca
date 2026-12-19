import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { GitLabProjectRef } from '../../../../shared/gitlab/gitlab-types'
import type { GitHubPrStartPoint, GitLabMrStartPoint } from '../../../../shared/worktree/types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { getRepoRoutingConnectionId } from '../../../../shared/execution-host/execution-host'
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
  fetchPrHeadTrackingRef,
  fetchGitHubPullRequestHeadRef
} from '../../../github/pull-requests/start-points/pr-head-tracking-ref'
import { resolveGitHubPrStartPoint } from '../../../github/pull-requests/start-points/pr-start-point'
import { resolvePrStartPointUnlessWslStopped } from '../../../github/pull-requests/start-points/pr-start-point-wsl-gate'
import { resolveGitHubReviewHeadRemote } from '../../../github/pull-requests/start-points/review-head-remote'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { reviewStartPointFailure } from '../../../../shared/worktree/hosted-review/review-start-point-failure-copy'

export function registerReviewBaseHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  const { store, runtime } = context

  ipc.handle(
    'worktrees:resolvePrBase',
    async (
      _event,
      args: {
        repoId: string
        prNumber: number
        headRefName?: string
        baseRefName?: string
        isCrossRepository?: boolean
        /** The user creating or launching from the PR: it may start a stopped WSL distro. */
        wakeWslDistro?: boolean
      }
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
      const fetchRemoteTrackingRef = (remote: string, branch: string, targetBranch: string) =>
        fetchPrHeadTrackingRef(repo, remote, branch, targetBranch, {
          localGitExecOptions: getLocalProjectGitExecOptions(store, repo)
        })
      const fetchPullRequestHeadRef = (remote: string, prNumber: number, targetBranch: string) =>
        fetchGitHubPullRequestHeadRef(repo, remote, prNumber, targetBranch, {
          localGitExecOptions: getLocalProjectGitExecOptions(store, repo)
        })

      // Source Control's push-target ensure asks unprompted; it must not start a stopped distro (E9).
      const { wslDistro } = connectionId ? {} : getWorktreeCreatePrefetchGitOptions(store, repo)
      return resolvePrStartPointUnlessWslStopped(
        { path: repo.path, wslDistro },
        { wakeWslDistro: args.wakeWslDistro },
        () =>
          resolveGitHubPrStartPoint({
            repoPath: repo.path,
            prNumber: args.prNumber,
            headRefName: args.headRefName,
            baseRefName: args.baseRefName,
            isCrossRepository: args.isCrossRepository,
            issueSourcePreference: repo.issueSourcePreference,
            connectionId,
            localGitOptions: localGhOptions,
            gitExec,
            fetchRemoteTrackingRef,
            fetchPullRequestHeadRef,
            // Share source preference and hosting identity across local, WSL and SSH creation.
            resolveRemote: () =>
              resolveGitHubReviewHeadRemote({
                repoPath: repo.path,
                issueSourcePreference: repo.issueSourcePreference,
                connectionId,
                localGitOptions: localGhOptions,
                gitExec
              })
          })
      )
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
        expectedProjectRef?: GitLabProjectRef
        /** The user creating from the MR: it may start a stopped WSL distro. */
        wakeWslDistro?: boolean
      }
    ): Promise<GitLabMrStartPoint | { error: string }> => {
      return runtime.resolveManagedMrBase({
        repoSelector: `id:${args.repoId}`,
        mrIid: args.mrIid,
        sourceBranch: args.sourceBranch,
        targetBranch: args.targetBranch,
        isCrossRepository: args.isCrossRepository,
        expectedProjectRef: args.expectedProjectRef,
        wakeWslDistro: args.wakeWslDistro
      })
    }
  )
}
