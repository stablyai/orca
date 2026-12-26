import type {
  GitHistoryOptions,
  GitHistoryResult
} from '../../../../shared/git/history/git-history-types'
import type { GitMutationInFlight } from '../../../../shared/git/commands/git-mutation-in-flight'
import { isGitWorktreeMutationInFlight } from '../../../git/command-runner/git-worktree-mutation-state'
import type { BranchSwitchTarget } from '../../../../shared/git/branch-switch-target'
import {
  BranchSwitchLandedWithWarningError,
  switchBranchGuarded
} from '../../../git/worktrees/checkout/branch-switch'
import type {
  GitConflictOperation,
  GitStagingArea,
  GitStatusResult
} from '../../../../shared/git/status/git-status-types'
import type {
  RuntimeGitSwitchResult,
  RuntimeGitCheckoutResult,
  RuntimeGitLocalBranches
} from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { GitProviderStatusOptions } from '../../../providers/git/status-options'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost,
  type RuntimeGitTarget
} from './runtime-git-command-target'
import {
  assertRuntimeReadWslDistroRunning,
  readRuntimeGitUnlessWslStopped
} from './runtime-wsl-background-read-gate'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { realpath } from 'node:fs/promises'
import type { WorktreeAtRiskLocalFiles } from '../../../../shared/worktree/removal/at-risk-local-files'
import { gitRepoRootFor } from './runtime-git-repo-path'
import { readWorktreeAtRiskLocalFiles } from '../../../git/worktrees/removal/worktree-at-risk-local-files'
import { withCheckoutOnlyArchiveHook } from '../../../workspace-hooks/checkout-only-archive-hook'

const FOLDER_PROJECT_STATUS_READ_ERROR =
  'fatal: not a git repository (or any of the parent directories): .git'

// Followers nobody is looking at: a stopped distro must stay stopped for them.
async function resolveGatedGitTarget(
  host: RuntimeGitCommandHost,
  worktreeSelector: string
): Promise<RuntimeGitTarget> {
  const target = await host.resolveRuntimeGitTarget(worktreeSelector)
  await assertRuntimeReadWslDistroRunning(target, localGitOptionsForTarget(target).wslDistro)
  return target
}

export class RuntimeGitStatusCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  async getRuntimeGitStatus(
    worktreeSelector: string,
    /** `wakeWslDistro`: a user act (switching here, Retry) that may start a stopped WSL distro. */
    {
      wakeWslDistro,
      ...options
    }: Omit<GitProviderStatusOptions, 'pushTarget'> & {
      wakeWslDistro?: boolean
    } = {},
    repoPath?: string
  ): Promise<GitStatusResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    // Git would report an enclosing repo's changes, with ../ paths, for a folder project inside it;
    // answer as Git does for a plain folder so clients keep skipping repository-only reads.
    // The repo row may be another host's fallback; only this host's folder row proves the target is a folder.
    if (
      !repoPath &&
      target.repo &&
      isFolderRepo(target.repo) &&
      getRepoExecutionHostId(target.repo) === target.executionHostId
    ) {
      return {
        entries: [],
        conflictOperation: 'unknown',
        readError: FOLDER_PROJECT_STATUS_READ_ERROR
      }
    }
    return readRuntimeGitUnlessWslStopped(
      target,
      async () => {
        requireLocalRuntimeGitRoute(target)
        const root = await gitRepoRootFor(
          target.worktree.path,
          repoPath,
          localGitOptionsForTarget(target)
        )
        const nestedRepository =
          Boolean(repoPath) && root !== (await realpath(target.worktree.path))
        const provider = requireRuntimeGitProvider(target, { nestedRepository })
        const statusOptions =
          !nestedRepository && target.worktree.pushTarget
            ? { ...options, pushTarget: target.worktree.pushTarget }
            : options
        return Object.keys(statusOptions).length > 0
          ? provider.getStatus(root, statusOptions)
          : provider.getStatus(root)
      },
      wakeWslDistro
    )
  }

  /**
   * Runs a client's Git mutation as a user act: it may start a stopped WSL distro, and passive
   * reads trust the distro again once it settles.
   */
  async runRuntimeGitUserAct<T>(worktreeSelector: string, act: () => Promise<T>): Promise<T> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return readRuntimeGitUnlessWslStopped(target, act, true)
  }

  async getRuntimeGitSubmoduleStatus(
    worktreeSelector: string,
    submodulePath: string,
    area: GitStagingArea = 'unstaged'
  ): Promise<GitStatusResult> {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    return requireRuntimeGitProvider(target).getSubmoduleStatus(
      target.worktree.path,
      submodulePath,
      area
    )
  }

  async checkRuntimeGitIgnoredPaths(
    worktreeSelector: string,
    relativePaths: string[]
  ): Promise<string[]> {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    return requireRuntimeGitProvider(target).checkIgnoredPaths(target.worktree.path, relativePaths)
  }

  async getRuntimeGitRefs(worktreeSelector: string, query?: string, repoPath?: string) {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    return requireRuntimeGitProvider(target).getHistoryRefs(
      await gitRepoRootFor(target.worktree.path, repoPath, localGitOptionsForTarget(target)),
      query
    )
  }

  async getRuntimeGitRemotes(
    worktreeSelector: string,
    repoPath?: string
  ): Promise<{ name: string; url: string }[]> {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    return requireRuntimeGitProvider(target).listRemoteUrls(
      await gitRepoRootFor(target.worktree.path, repoPath, localGitOptionsForTarget(target))
    )
  }

  async getRuntimeGitHistory(
    worktreeSelector: string,
    options: GitHistoryOptions = {},
    wakeWslDistro = false,
    repoPath?: string
  ): Promise<GitHistoryResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return readRuntimeGitUnlessWslStopped(
      target,
      async () =>
        requireRuntimeGitProvider(target).getHistory(
          await gitRepoRootFor(target.worktree.path, repoPath, localGitOptionsForTarget(target)),
          options
        ),
      wakeWslDistro
    )
  }

  async getRuntimeGitConflictOperation(worktreeSelector: string): Promise<GitConflictOperation> {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    return requireRuntimeGitProvider(target).detectConflictOperation(target.worktree.path)
  }

  async getRuntimeGitMutationInFlight(worktreeSelector: string): Promise<GitMutationInFlight> {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    requireLocalRuntimeGitRoute(target)
    return {
      inFlight: await isGitWorktreeMutationInFlight(
        target.worktree.path,
        localGitOptionsForTarget(target)
      )
    }
  }

  async readRuntimeWorktreeAtRiskLocalFiles(
    worktreeSelector: string,
    signal?: AbortSignal
  ): Promise<WorktreeAtRiskLocalFiles> {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    requireLocalRuntimeGitRoute(target)
    return withCheckoutOnlyArchiveHook(
      readWorktreeAtRiskLocalFiles({
        worktreePath: target.worktree.path,
        mainCheckoutPath: target.repo?.path ?? null,
        gitOptions: { ...localGitOptionsForTarget(target), ...(signal ? { signal } : {}) }
      }),
      target.repo,
      target.worktree.path
    )
  }

  async checkoutRuntimeGitBranch(
    worktreeSelector: string,
    branch: string,
    detached = false
  ): Promise<RuntimeGitCheckoutResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const provider = requireRuntimeGitProvider(target)
    const worktreePath = target.worktree.path
    const checkoutTarget = detached ? branch.toLowerCase() : branch
    const result = await switchBranchGuarded(
      worktreePath,
      detached ? { commitId: checkoutTarget } : checkoutTarget,
      localGitOptionsForTarget(target),
      {
        getStatus: () =>
          provider.getStatus(worktreePath, {
            admissionTier: 'interactive',
            includeLineStats: false
          }),
        checkout: () => provider.checkoutBranch(worktreePath, checkoutTarget, undefined, detached),
        getAgentBlocker: async () => this.host.getAgentSwitchBlocker?.(worktreePath) ?? null,
        onSwitched: () => this.host.recordBranchSwitched?.(target.worktree, detached)
      }
    )
    return { ok: true, branch: result.branch }
  }

  async switchRuntimeGitBranch(
    worktreeSelector: string,
    branchTarget: BranchSwitchTarget
  ): Promise<RuntimeGitSwitchResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const provider = requireRuntimeGitProvider(target)
    const path = target.worktree.path
    try {
      const result = await switchBranchGuarded(
        path,
        branchTarget,
        localGitOptionsForTarget(target),
        {
          getStatus: () =>
            provider.getStatus(path, { admissionTier: 'interactive', includeLineStats: false }),
          checkout: (branch, creation) =>
            creation
              ? provider.checkoutBranch(path, branch, creation)
              : provider.checkoutBranch(path, branch),
          getAgentBlocker: async () => this.host.getAgentSwitchBlocker?.(path) ?? null,
          onSwitched: () => this.host.recordBranchSwitched?.(target.worktree)
        }
      )
      return { ok: true, branch: result.branch, head: result.head }
    } catch (error) {
      if (error instanceof BranchSwitchLandedWithWarningError) {
        return { ok: true, branch: error.branch, head: error.head, warning: error.message }
      }
      throw error
    }
  }

  async listRuntimeGitLocalBranches(
    worktreeSelector: string,
    wakeWslDistro = false
  ): Promise<RuntimeGitLocalBranches> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return readRuntimeGitUnlessWslStopped(
      target,
      () => requireRuntimeGitProvider(target).listLocalBranches(target.worktree.path),
      wakeWslDistro
    )
  }
}
