import type { GitCommitAction } from '../../../../shared/git/commands/git-commit-action'
import type {
  GitForkSyncExpectedUpstream,
  GitForkSyncResult
} from '../../../../shared/git/remotes/git-fork-sync'
import type { GitUpstreamDivergedProbeMode } from '../../../../shared/git/remotes/git-upstream-status'
import type {
  GitAbortOperationRequest,
  ContinueRebaseAction,
  ContinueRebaseRequest,
  ContinueRebaseResult,
  GitUpstreamStatus,
  RebaseFromBaseResult,
  GitPullResult
} from '../../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import {
  assertRuntimeReadWslDistroRunning,
  readRuntimeGitUnlessWslStopped
} from './runtime-wsl-background-read-gate'
import { prepareRuntimeRemoteSync, resolveRuntimePushTarget } from './runtime-git-push-target'
import { assertGitSyncBranch } from '../../../git/remotes/remote'
import type {
  LocalBaseBranchSyncRequest,
  LocalBaseBranchSyncResult,
  LocalBaseBranchUndoResult
} from '../../../../shared/worktree/base-refs/local-base-branch-sync'
import type { StaleWorktreeBaseRetryResult } from '#shared/worktree/base-refs/stale-worktree-base'
import type {
  LocalBaseBranchSyncScope,
  LocalBaseBranchSyncStatus
} from '../../../git/worktrees/creation/local-base-branch-sync-commands'
import { fetchGitHubForkParent } from '../../../github/client/fetch/repo-slug-upstream'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost,
  type RuntimeGitTarget
} from './runtime-git-command-target'

/** One Sync operation as the RPC names it: the created workspace, its repo, the operation and the caller. */
export type LocalBaseBranchSyncCall = {
  worktree: string
  repoId: string
  operationId: string
  callerId: string
}

function syncScope(
  target: RuntimeGitTarget,
  call: LocalBaseBranchSyncCall
): LocalBaseBranchSyncScope {
  return { repoPath: target.worktree.path, operationId: call.operationId, callerId: call.callerId }
}

export class RuntimeGitSyncCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  private async prepareRemoteSync(
    target: RuntimeGitTarget,
    pushTarget: GitPushTarget | undefined,
    expectedBranch?: string
  ) {
    await this.assertSyncBranch(target, expectedBranch)
    return prepareRuntimeRemoteSync(this.host, target, pushTarget)
  }

  private async assertSyncBranch(target: RuntimeGitTarget, expectedBranch: string | undefined) {
    if (expectedBranch) {
      const provider = requireRuntimeGitProvider(target)
      await assertGitSyncBranch((args) => provider.exec(args, target.worktree.path), expectedBranch)
    }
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
    pushTarget?: GitPushTarget,
    options?: { divergedProbeMode?: GitUpstreamDivergedProbeMode; expectedBranch?: string }
  ): Promise<GitUpstreamStatus> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    // A poll no user asked for: never start a stopped WSL distro.
    await assertRuntimeReadWslDistroRunning(target, localGitOptionsForTarget(target).wslDistro)
    const provider = requireRuntimeGitProvider(target)
    const effective = await resolveRuntimePushTarget(target, pushTarget)
    const status = await provider.getUpstreamStatus(target.worktree.path, effective, options)
    await this.assertSyncBranch(target, options?.expectedBranch)
    return status
  }

  async fetchRuntimeGit(
    worktreeSelector: string,
    pushTarget?: GitPushTarget,
    forSync?: boolean
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const sync = await this.prepareRemoteSync(target, pushTarget)
    await sync.provider.fetchRemote(target.worktree.path, sync.pushTarget, forSync)
    return { ok: true }
  }

  async syncRuntimeGitForkDefaultBranch(
    worktreeSelector: string,
    expectedUpstream: GitForkSyncExpectedUpstream,
    background = false
  ): Promise<GitForkSyncResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    // Safe-auto sync runs on catalog load, not a user act: never start a stopped WSL distro.
    if (background) {
      await assertRuntimeReadWslDistroRunning(target, localGitOptionsForTarget(target).wslDistro)
    }
    const localGitExecOptions = {
      ...localGitOptionsForTarget(target),
      admissionTier: 'interactive' as const
    }
    return requireRuntimeGitProvider(target).syncForkDefaultBranch(
      target.worktree.path,
      expectedUpstream,
      (_originPath, signal) =>
        fetchGitHubForkParent(target.worktree.path, null, { localGitExecOptions, signal })
    )
  }

  /** Ref-only: runs Git on this host for the created workspace's repo, never in a checkout. */
  async syncRuntimeLocalBaseBranch(
    call: LocalBaseBranchSyncCall,
    request: LocalBaseBranchSyncRequest
  ): Promise<LocalBaseBranchSyncResult> {
    const target = await this.host.resolveRuntimeGitTarget(call.worktree)
    requireLocalRuntimeGitRoute(target)
    // The selector must still name a workspace of the repo the card was about.
    if (target.repo?.id !== call.repoId) {
      return { status: 'failed', reason: 'not_eligible' }
    }
    const { syncLocalBaseBranch } =
      await import('../../../git/worktrees/creation/local-base-branch-sync-commands')
    return syncLocalBaseBranch(syncScope(target, call), request, localGitOptionsForTarget(target))
  }

  async readRuntimeLocalBaseBranchSyncStatus(
    call: LocalBaseBranchSyncCall
  ): Promise<LocalBaseBranchSyncStatus> {
    const target = await this.host.resolveRuntimeGitTarget(call.worktree)
    requireLocalRuntimeGitRoute(target)
    if (target.repo?.id !== call.repoId) {
      return { status: 'unknown' }
    }
    const { readLocalBaseBranchSyncStatus } =
      await import('../../../git/worktrees/creation/local-base-branch-sync-commands')
    // A follow-up poll after a lost Sync reply; only the Sync itself may start a stopped WSL distro.
    return readRuntimeGitUnlessWslStopped(target, () =>
      readLocalBaseBranchSyncStatus(syncScope(target, call), localGitOptionsForTarget(target))
    )
  }

  async undoRuntimeLocalBaseBranchSync(
    call: LocalBaseBranchSyncCall
  ): Promise<LocalBaseBranchUndoResult> {
    const target = await this.host.resolveRuntimeGitTarget(call.worktree)
    requireLocalRuntimeGitRoute(target)
    if (target.repo?.id !== call.repoId) {
      return { status: 'failed', reason: 'not_eligible' }
    }
    const { undoLocalBaseBranchSyncOnHost } =
      await import('../../../git/worktrees/creation/local-base-branch-sync-commands')
    return undoLocalBaseBranchSyncOnHost(syncScope(target, call), localGitOptionsForTarget(target))
  }

  /** The "couldn't fetch" card's Try again: fetches the base, then moves a workspace with no work of its own to it. */
  async retryRuntimeStaleBase(
    worktreeSelector: string,
    baseRef: string
  ): Promise<StaleWorktreeBaseRetryResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    requireLocalRuntimeGitRoute(target)
    const options = localGitOptionsForTarget(target)
    const worktreePath = target.worktree.path
    const [
      { resolveRemoteTrackingBase },
      { staleRemoteTrackingBase },
      { fastForwardWorkspaceToBase }
    ] = await Promise.all([
      import('../../repositories/remote-tracking-base-resolution'),
      import('../../repositories/runtime-remote-tracking-base-fetch'),
      import('../../../git/worktrees/creation/fast-forward-workspace-to-base')
    ])
    const base = await resolveRemoteTrackingBase(worktreePath, baseRef, options)
    const fetches = this.host.getRemoteFetches?.()
    if (!base || !fetches) {
      throw new Error(`Base ref "${baseRef}" is not a remote branch.`)
    }
    const fetched = await fetches.getOrStartRemoteTrackingBaseRefresh(worktreePath, base, options)
    const staleBase = staleRemoteTrackingBase(fetched, base, false)
    return staleBase
      ? { status: 'fetch_failed', staleBase }
      : { status: await fastForwardWorkspaceToBase(worktreePath, base.ref, options) }
  }

  async pullRuntimeGit(
    worktreeSelector: string,
    pushTarget?: GitPushTarget,
    afterFetch?: boolean,
    expectedBranch?: string
  ): Promise<{ ok: true } & GitPullResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const sync = await this.prepareRemoteSync(target, pushTarget, expectedBranch)
    const result = await sync.provider.pullBranch(
      target.worktree.path,
      sync.pushTarget,
      afterFetch,
      expectedBranch
    )
    return { ok: true, ...result }
  }

  async fastForwardRuntimeGit(
    worktreeSelector: string,
    pushTarget?: GitPushTarget
  ): Promise<{ ok: true } & GitPullResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const sync = await this.prepareRemoteSync(target, pushTarget)
    const result = await sync.provider.fastForwardBranch(target.worktree.path, sync.pushTarget)
    return { ok: true, ...result }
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
    forceWithLease?: boolean,
    expectedBranch?: string
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const sync = await this.prepareRemoteSync(target, pushTarget, expectedBranch)
    await sync.provider.pushBranch(target.worktree.path, publish === true, sync.pushTarget, {
      forceWithLease: forceWithLease === true,
      expectedBranch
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
