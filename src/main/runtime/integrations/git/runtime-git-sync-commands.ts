import type { GitCommitAction } from '../../../../shared/git/commands/git-commit-action'
import type {
  GitForkSyncExpectedUpstream,
  GitForkSyncResult
} from '../../../../shared/git/remotes/git-fork-sync'
import type {
  GitAbortOperationRequest,
  ContinueRebaseAction,
  ContinueRebaseRequest,
  ContinueRebaseResult,
  GitUpstreamStatus,
  RebaseFromBaseResult
} from '../../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import { materializeWorktreePushTargetRemote } from '../../../ipc/worktrees/worktree-remote'
import { assertRuntimeReadWslDistroRunning } from './runtime-wsl-background-read-gate'
import type { LocalGitProvider } from '../../../providers/git/local-provider'
import type {
  LocalBaseBranchSyncRequest,
  LocalBaseBranchSyncResult,
  LocalBaseBranchUndoRequest,
  LocalBaseBranchUndoResult
} from '../../../../shared/worktree/base-refs/local-base-branch-sync'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost,
  type RuntimeGitTarget
} from './runtime-git-command-target'

export class RuntimeGitSyncCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  /** Materialize on the worktree host without Store ownership/refspec side effects; persist new push remotes via the resolved worktree's host callback (#17828). */
  private async prepareRemoteSync(
    target: RuntimeGitTarget,
    pushTarget: GitPushTarget | undefined
  ): Promise<{ provider: LocalGitProvider; pushTarget: GitPushTarget | undefined }> {
    const provider = requireRuntimeGitProvider(target)
    const materialized = pushTarget
      ? await materializeWorktreePushTargetRemote(
          target.worktree.path,
          pushTarget,
          undefined,
          target.repo?.id,
          localGitOptionsForTarget(target)
        )
      : undefined
    if (materialized?.remoteCreated) {
      this.host.persistMaterializedPushTarget?.(target.worktree, materialized)
    }
    return { provider, pushTarget: materialized }
  }

  async abortRuntimeGitMerge(
    worktreeSelector: string,
    request?: GitAbortOperationRequest
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    await requireRuntimeGitProvider(target).abortMerge(target.worktree.path, request)
    return { ok: true }
  }

  async abortRuntimeGitRebase(
    worktreeSelector: string,
    request?: GitAbortOperationRequest
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    await requireRuntimeGitProvider(target).abortRebase(target.worktree.path, request)
    return { ok: true }
  }

  async continueRuntimeGitRebase(
    worktreeSelector: string,
    action: ContinueRebaseAction = 'continue',
    request: ContinueRebaseRequest = {}
  ): Promise<ContinueRebaseResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    // inspect is sent by an effect no user asked for: never start a stopped WSL distro. Continue is a user act.
    if (action === 'inspect') {
      await assertRuntimeReadWslDistroRunning(target, localGitOptionsForTarget(target).wslDistro)
    }
    return requireRuntimeGitProvider(target).continueRebase(target.worktree.path, action, request)
  }

  async readRuntimeGitRebaseAutoStash(worktreeSelector: string): Promise<{ autoStash: boolean }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    // A read no user mutation asked for: never start a stopped WSL distro.
    await assertRuntimeReadWslDistroRunning(target, localGitOptionsForTarget(target).wslDistro)
    return {
      autoStash: await requireRuntimeGitProvider(target).readRebaseAutoStash(target.worktree.path)
    }
  }

  async getRuntimeGitUpstreamStatus(
    worktreeSelector: string,
    pushTarget?: GitPushTarget
  ): Promise<GitUpstreamStatus> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    // A poll no user asked for: never start a stopped WSL distro (E9).
    await assertRuntimeReadWslDistroRunning(target, localGitOptionsForTarget(target).wslDistro)
    return requireRuntimeGitProvider(target).getUpstreamStatus(target.worktree.path, pushTarget)
  }

  async fetchRuntimeGit(
    worktreeSelector: string,
    pushTarget?: GitPushTarget
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const sync = await this.prepareRemoteSync(target, pushTarget)
    await sync.provider.fetchRemote(target.worktree.path, sync.pushTarget)
    return { ok: true }
  }

  async syncRuntimeGitForkDefaultBranch(
    worktreeSelector: string,
    expectedUpstream: GitForkSyncExpectedUpstream
  ): Promise<GitForkSyncResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).syncForkDefaultBranch(
      target.worktree.path,
      expectedUpstream
    )
  }

  /** Ref-only: runs Git on this host for the created workspace's repo, never in a checkout. */
  async syncRuntimeLocalBaseBranch(
    worktreeSelector: string,
    request: LocalBaseBranchSyncRequest
  ): Promise<LocalBaseBranchSyncResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    requireLocalRuntimeGitRoute(target)
    const { syncLocalBaseBranch } =
      await import('../../../git/worktrees/creation/local-base-branch-sync-commands')
    return syncLocalBaseBranch(target.worktree.path, request, localGitOptionsForTarget(target))
  }

  async undoRuntimeLocalBaseBranchSync(
    worktreeSelector: string,
    request: LocalBaseBranchUndoRequest
  ): Promise<LocalBaseBranchUndoResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    requireLocalRuntimeGitRoute(target)
    const { undoLocalBaseBranchSyncOnHost } =
      await import('../../../git/worktrees/creation/local-base-branch-sync-commands')
    return undoLocalBaseBranchSyncOnHost(
      target.worktree.path,
      request,
      localGitOptionsForTarget(target)
    )
  }

  async pullRuntimeGit(
    worktreeSelector: string,
    pushTarget?: GitPushTarget
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const sync = await this.prepareRemoteSync(target, pushTarget)
    await sync.provider.pullBranch(target.worktree.path, sync.pushTarget)
    return { ok: true }
  }

  async fastForwardRuntimeGit(
    worktreeSelector: string,
    pushTarget?: GitPushTarget
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const sync = await this.prepareRemoteSync(target, pushTarget)
    await sync.provider.fastForwardBranch(target.worktree.path, sync.pushTarget)
    return { ok: true }
  }

  async rebaseRuntimeGitFromBase(
    worktreeSelector: string,
    baseRef: string
  ): Promise<{ ok: true } & RebaseFromBaseResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const result = await requireRuntimeGitProvider(target).rebaseFromBase(
      target.worktree.path,
      baseRef
    )
    return { ok: true, ...result }
  }

  async pushRuntimeGit(
    worktreeSelector: string,
    publish?: boolean,
    pushTarget?: GitPushTarget,
    forceWithLease?: boolean
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const sync = await this.prepareRemoteSync(target, pushTarget)
    await sync.provider.pushBranch(target.worktree.path, publish === true, sync.pushTarget, {
      forceWithLease: forceWithLease === true
    })
    return { ok: true }
  }

  async commitRuntimeGit(
    worktreeSelector: string,
    message: string
  ): Promise<{ success: boolean; error?: string }> {
    if (message.trim().length === 0) {
      throw new Error('Commit message is required')
    }
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).commit(target.worktree.path, message)
  }

  async createRuntimeGitBranch(worktreeSelector: string, name: string, startPoint: string) {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).createBranch(target.worktree.path, name, startPoint)
  }

  async cherryPickRuntimeGit(worktreeSelector: string, commitId: string) {
    return this.applyRuntimeCommit(worktreeSelector, 'cherry-pick', commitId)
  }

  async revertRuntimeGit(worktreeSelector: string, commitId: string) {
    return this.applyRuntimeCommit(worktreeSelector, 'revert', commitId)
  }

  private async applyRuntimeCommit(
    worktreeSelector: string,
    operation: GitCommitAction,
    commitId: string
  ) {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).applyCommit(target.worktree.path, operation, commitId)
  }

  async sequencerAbortRuntimeGit(
    worktreeSelector: string,
    operation: GitCommitAction,
    request?: GitAbortOperationRequest
  ) {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    await requireRuntimeGitProvider(target).recoverSequencer(
      target.worktree.path,
      operation,
      'abort',
      request
    )
    return { ok: true }
  }

  async sequencerContinueRuntimeGit(worktreeSelector: string, operation: GitCommitAction) {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const result = await requireRuntimeGitProvider(target).recoverSequencer(
      target.worktree.path,
      operation,
      'continue'
    )
    return result ?? { ok: true }
  }

  async completeRuntimeGitMerge(
    worktreeSelector: string
  ): Promise<{ success: boolean; error?: string }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).completeMerge(target.worktree.path)
  }
}
