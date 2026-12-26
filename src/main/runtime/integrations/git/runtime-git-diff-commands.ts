import { readFolderAwareDiff } from '../../../source-control/original-folder-diff'
import type {
  GitBranchCompareResult,
  GitCommitCompareResult,
  GitDiffResult
} from '../../../../shared/git/diff/git-diff-compare-types'
import type { GitBlameResult } from '../../../../shared/git/blame/git-blame-types'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { assertGitDiffWithinTransportBudget } from '../../../../shared/git/diff/git-diff-transport-budget'
import { getBranchDiff } from '../../../git/source-control/comparisons/branch-diff'
import { gitRepoRootFor } from './runtime-git-repo-path'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import {
  localGitOptionsForTarget,
  normalizeRuntimeGitRelativePath,
  requireLocalRuntimeGitRoute,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'
import { readRuntimeGitUnlessWslStopped } from './runtime-wsl-background-read-gate'

export class RuntimeGitDiffCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  // Why: cap the payload after execution-host dispatch.
  async getRuntimeGitDiff(
    worktreeSelector: string,
    filePath: string,
    staged: boolean,
    compareAgainstHead?: boolean,
    maxContentBytes?: number,
    oldPath?: string,
    encoding?: GitDiffEncodingOptions,
    wakeWslDistro = false,
    repoPath?: string
  ): Promise<GitDiffResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath, target)
    const oldRelativePath = oldPath ? normalizeRuntimeGitRelativePath(oldPath, target) : undefined
    const diff = await readRuntimeGitUnlessWslStopped(
      target,
      async () => {
        const provider = requireRuntimeGitProvider(target, {
          diffContent: { ...encoding, maxContentBytes }
        })
        return readFolderAwareDiff(
          this.host.getFolderDiffCatalog?.(),
          target.repo,
          {
            worktreePath: await gitRepoRootFor(
              target.worktree.path,
              repoPath,
              localGitOptionsForTarget(target)
            ),
            filePath: relativePath,
            oldPath: oldRelativePath,
            staged,
            gitOptions: localGitOptionsForTarget(target)
          },
          (paths) =>
            provider.getDiff(
              paths.worktreePath,
              paths.filePath,
              staged,
              compareAgainstHead,
              paths.oldPath
            )
        )
      },
      wakeWslDistro
    )
    return assertGitDiffWithinTransportBudget(diff, maxContentBytes)
  }

  async getRuntimeGitBranchCompare(
    worktreeSelector: string,
    baseRef: string,
    admissionTier: GitAdmissionTier = 'interactive'
  ): Promise<GitBranchCompareResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    // Polled while Source Control shows the branch; the status wake starts the distro.
    return readRuntimeGitUnlessWslStopped(target, () =>
      requireRuntimeGitProvider(target).getBranchCompare(target.worktree.path, baseRef, {
        admissionTier
      })
    )
  }

  async getRuntimeGitCommitCompare(
    worktreeSelector: string,
    commitId: string,
    wakeWslDistro = false,
    repoPath?: string
  ): Promise<GitCommitCompareResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return readRuntimeGitUnlessWslStopped(
      target,
      async () =>
        requireRuntimeGitProvider(target).getCommitCompare(
          await gitRepoRootFor(target.worktree.path, repoPath, localGitOptionsForTarget(target)),
          commitId
        ),
      wakeWslDistro
    )
  }

  async getRuntimeGitBranchDiff(
    worktreeSelector: string,
    compare: { mergeBase: string; headOid: string },
    filePath: string,
    oldPath?: string,
    maxContentBytes?: number,
    encoding?: GitDiffEncodingOptions,
    wakeWslDistro = false
  ): Promise<GitDiffResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath, target)
    const oldRelativePath = oldPath ? normalizeRuntimeGitRelativePath(oldPath, target) : undefined
    requireLocalRuntimeGitRoute(target)
    const diff = await readRuntimeGitUnlessWslStopped(
      target,
      () =>
        getBranchDiff(
          target.worktree.path,
          {
            mergeBase: compare.mergeBase,
            headOid: compare.headOid,
            filePath: relativePath,
            oldPath: oldRelativePath
          },
          {
            ...localGitOptionsForTarget(target),
            admissionTier: 'interactive',
            ...encoding,
            maxContentBytes
          }
        ),
      wakeWslDistro
    )
    return assertGitDiffWithinTransportBudget(diff, maxContentBytes)
  }

  async getRuntimeGitCommitDiff(
    worktreeSelector: string,
    args: { commitOid: string; parentOid?: string | null; filePath: string; oldPath?: string },
    maxContentBytes?: number,
    encoding?: GitDiffEncodingOptions,
    wakeWslDistro = false,
    repoPath?: string
  ): Promise<GitDiffResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(args.filePath, target)
    const oldRelativePath = args.oldPath
      ? normalizeRuntimeGitRelativePath(args.oldPath, target)
      : undefined
    const diff = await readRuntimeGitUnlessWslStopped(
      target,
      async () =>
        requireRuntimeGitProvider(target, {
          diffContent: { ...encoding, maxContentBytes }
        }).getCommitDiff(
          await gitRepoRootFor(target.worktree.path, repoPath, localGitOptionsForTarget(target)),
          {
            commitOid: args.commitOid,
            parentOid: args.parentOid,
            filePath: relativePath,
            oldPath: oldRelativePath
          }
        ),
      wakeWslDistro
    )
    return assertGitDiffWithinTransportBudget(diff, maxContentBytes)
  }

  async getRuntimeGitRemoteFileUrl(
    worktreeSelector: string,
    relativePath: string,
    line: number,
    endLine?: number,
    wakeWslDistro = false
  ): Promise<string | null> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const normalizedRelativePath = normalizeRuntimeGitRelativePath(relativePath, target)
    return readRuntimeGitUnlessWslStopped(
      target,
      () =>
        requireRuntimeGitProvider(target).getRemoteFileUrl(
          target.worktree.path,
          normalizedRelativePath,
          line,
          endLine
        ),
      wakeWslDistro
    )
  }

  async getRuntimeGitRemoteCommitUrl(
    worktreeSelector: string,
    sha: string,
    wakeWslDistro = false
  ): Promise<string | null> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return readRuntimeGitUnlessWslStopped(
      target,
      () => requireRuntimeGitProvider(target).getRemoteCommitUrl(target.worktree.path, sha),
      wakeWslDistro
    )
  }

  async getRuntimeGitBlame(
    worktreeSelector: string,
    filePath: string,
    knownHeadOid?: string
  ): Promise<GitBlameResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath, target)
    // Passive, as on desktop: blame follows the cursor, never a wake.
    return readRuntimeGitUnlessWslStopped(target, () =>
      requireRuntimeGitProvider(target).getBlame(target.worktree.path, relativePath, knownHeadOid)
    )
  }
}
