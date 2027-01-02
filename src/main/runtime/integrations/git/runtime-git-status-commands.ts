import { join, relative } from 'node:path'
import type { GitHistoryOptions, GitHistoryResult } from '#shared/git/history/git-history-types'
import type { GitMutationInFlight } from '#shared/git/commands/git-mutation-in-flight'
import { isGitWorktreeMutationInFlight } from '../../../git/command-runner/git-worktree-mutation-state'
import type { BranchSwitchTarget } from '#shared/git/branch-switch-target'
import {
  BranchSwitchLandedWithWarningError,
  switchBranchGuarded
} from '../../../git/worktrees/checkout/branch-switch'
import type {
  GitConflictOperation,
  GitStagingArea,
  GitStatusResult
} from '#shared/git/status/git-status-types'
import type {
  RuntimeGitSwitchResult,
  RuntimeGitCheckoutResult,
  RuntimeGitLocalBranches
} from '#shared/worktree/catalog/runtime-worktree-contracts'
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
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { FOLDER_PROJECT_STATUS_READ_ERROR } from '#shared/git/status/folder-project-status-read-error'
import { isInnerRepoAnswer } from '#shared/git/status/inner-repo-status'
import { resolveSubmoduleWorktreePath } from '../../../git/source-control/submodules/submodule-paths'
import { pathExists } from '../../../git/source-control/mutations/git-conflict-operation'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import { readWorktreeAtRiskLocalFiles } from '../../../git/worktrees/removal/worktree-at-risk-local-files'
import { withCheckoutOnlyArchiveHook } from '../../../workspace-hooks/checkout-only-archive-hook'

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
    } = {}
  ): Promise<GitStatusResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    // Git would report an enclosing repo's changes, with ../ paths, for a folder project inside it;
    // answer as Git does for a plain folder so clients keep skipping repository-only reads.
    // The repo row may be another host's fallback; only this host's folder row proves the target is a folder.
    const repo =
      target.repo && getRepoExecutionHostId(target.repo) === target.executionHostId
        ? target.repo
        : undefined
    if (repo && isFolderRepo(repo)) {
      return {
        entries: [],
        conflictOperation: 'unknown',
        folderProject: true,
        readError: FOLDER_PROJECT_STATUS_READ_ERROR
      }
    }
    const provider = requireRuntimeGitProvider(target)
    const statusOptions: GitProviderStatusOptions = target.worktree.pushTarget
      ? { ...options, pushTarget: target.worktree.pushTarget }
      : options
    const read = () =>
      Object.keys(statusOptions).length > 0
        ? provider.getStatus(target.worktree.path, statusOptions)
        : provider.getStatus(target.worktree.path)
    // A client's poll must not boot a stopped distro, as the desktop IPC twin refuses it.
    const status =
      target.executionHostId !== LOCAL_EXECUTION_HOST_ID
        ? await read()
        : await guardWslUncPathAccess(target.worktree.path, read, {
            wake: wakeWslDistro === true,
            wslDistro: localGitOptionsForTarget(target).wslDistro
          })
    return repo && status.readError === FOLDER_PROJECT_STATUS_READ_ERROR
      ? { ...status, folderProject: false }
      : status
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
    area: GitStagingArea = 'unstaged',
    uncommitted?: Pick<GitProviderStatusOptions, 'admissionTier' | 'signal'>
  ): Promise<GitStatusResult> {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    const provider = requireRuntimeGitProvider(target)
    if (!uncommitted) {
      return provider.getSubmoduleStatus(target.worktree.path, submodulePath, area)
    }
    const inner = await this.findInnerRepo(target.worktree.path, submodulePath)
    const status =
      inner && (await provider.getSubmoduleStatus(inner.root, inner.path, area, uncommitted))
    return status && isInnerRepoAnswer(status)
      ? status
      : {
          entries: [],
          conflictOperation: 'unknown',
          readError: status?.readError ?? FOLDER_PROJECT_STATUS_READ_ERROR
        }
  }

  /** By real paths, as Git then follows no link. Null outside the project, or where Git would answer for a repo around it. */
  private async findInnerRepo(
    worktreePath: string,
    submodulePath: string
  ): Promise<{ root: string; path: string } | null> {
    try {
      const folder = resolveSubmoduleWorktreePath(worktreePath, submodulePath)
      const root = await this.host.authorizePath(worktreePath)
      const path = relative(root, await this.host.authorizePath(folder))
      const gitEntry = join(resolveSubmoduleWorktreePath(root, path), '.git')
      const hasOwnGit = await pathExists(windowsFsPath(gitEntry))
      return hasOwnGit ? { root, path } : null
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Access denied')) {
        return null
      }
      throw error
    }
  }

  async checkRuntimeGitIgnoredPaths(
    worktreeSelector: string,
    relativePaths: string[]
  ): Promise<string[]> {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    return requireRuntimeGitProvider(target).checkIgnoredPaths(target.worktree.path, relativePaths)
  }

  async getRuntimeGitRefs(worktreeSelector: string, query?: string) {
    const target = await resolveGatedGitTarget(this.host, worktreeSelector)
    return requireRuntimeGitProvider(target).getHistoryRefs(target.worktree.path, query)
  }

  async getRuntimeGitHistory(
    worktreeSelector: string,
    options: GitHistoryOptions = {},
    wakeWslDistro = false
  ): Promise<GitHistoryResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return readRuntimeGitUnlessWslStopped(
      target,
      () => requireRuntimeGitProvider(target).getHistory(target.worktree.path, options),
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
        checkout: (_branch, _creation, leaveSubmodules) =>
          provider.checkoutBranch(
            worktreePath,
            checkoutTarget,
            undefined,
            detached,
            leaveSubmodules
          ),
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
          checkout: (branch, creation, leaveSubmodules) =>
            provider.checkoutBranch(path, branch, creation, false, leaveSubmodules),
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
