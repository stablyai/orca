import { readFolderAwareDiff } from '../../../source-control/original-folder-diff'
import type {
  GitBranchCompareResult,
  GitCommitCompareResult,
  GitDiffResult
} from '../../../../shared/git/diff/git-diff-compare-types'
import type { GitBlameResult } from '../../../../shared/git/blame/git-blame-types'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { getBranchDiff } from '../../../git/source-control/comparisons/branch-diff'
import { forgeRemotes } from '../../../providers/git/forge-web-remote'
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

  // Image previews must fit one frame even when the caller can read staged text.
  async getRuntimeGitDiff(
    worktreeSelector: string,
    filePath: string,
    staged: boolean,
    compareAgainstHead?: boolean,
    maxContentBytes?: number,
    oldPath?: string,
    options?: GitDiffEncodingOptions & { stagedInSubmodule?: boolean },
    wakeWslDistro = false
  ): Promise<GitDiffResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath, target)
    const oldRelativePath = oldPath ? normalizeRuntimeGitRelativePath(oldPath, target) : undefined
    return readRuntimeGitUnlessWslStopped(
      target,
      () => {
        const provider = requireRuntimeGitProvider(target, {
          diffContent: { ...options, maxContentBytes }
        })
        return readFolderAwareDiff(
          this.host.getFolderDiffCatalog?.(),
          target.repo,
          {
            worktreePath: target.worktree.path,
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
    wakeWslDistro = false
  ): Promise<GitCommitCompareResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return readRuntimeGitUnlessWslStopped(
      target,
      () => requireRuntimeGitProvider(target).getCommitCompare(target.worktree.path, commitId),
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
    return readRuntimeGitUnlessWslStopped(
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
  }

  async getRuntimeGitCommitDiff(
    worktreeSelector: string,
    args: { commitOid: string; parentOid?: string | null; filePath: string; oldPath?: string },
    maxContentBytes?: number,
    encoding?: GitDiffEncodingOptions,
    wakeWslDistro = false
  ): Promise<GitDiffResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(args.filePath, target)
    const oldRelativePath = args.oldPath
      ? normalizeRuntimeGitRelativePath(args.oldPath, target)
      : undefined
    return readRuntimeGitUnlessWslStopped(
      target,
      () =>
        requireRuntimeGitProvider(target, {
          diffContent: { ...encoding, maxContentBytes }
        }).getCommitDiff(target.worktree.path, {
          commitOid: args.commitOid,
          parentOid: args.parentOid,
          filePath: relativePath,
          oldPath: oldRelativePath
        }),
      wakeWslDistro
    )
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
        requireRuntimeGitProvider(target, { forgeRemotes }).getRemoteFileUrl(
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
      () =>
        requireRuntimeGitProvider(target, { forgeRemotes }).getRemoteCommitUrl(
          target.worktree.path,
          sha
        ),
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
