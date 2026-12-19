import type { RemoteRepoWebLink } from '../../../../shared/git/remotes/remote-repo-web-link'
import type {
  GitBranchCompareResult,
  GitCommitCompareResult,
  GitDiffResult
} from '../../../../shared/git/diff/git-diff-compare-types'
import type { GitBlameResult } from '../../../../shared/git/blame/git-blame-types'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { assertGitDiffWithinTransportBudget } from '../../../../shared/git/diff/git-diff-transport-budget'
import { getBranchDiff } from '../../../git/source-control/comparisons/branch-diff'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { normalizeRuntimeRelativePath } from '../../files/paths/runtime-relative-paths'
import {
  localGitOptionsForTarget,
  normalizeRuntimeGitRelativePath,
  requireLocalRuntimeGitRoute,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'
import { assertRuntimeReadWslDistroRunning } from './runtime-wsl-background-read-gate'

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
    encoding?: GitDiffEncodingOptions
  ): Promise<GitDiffResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath)
    const oldRelativePath = oldPath ? normalizeRuntimeGitRelativePath(oldPath) : undefined
    return assertGitDiffWithinTransportBudget(
      await requireRuntimeGitProvider(target, {
        diffContent: { ...encoding, maxContentBytes }
      }).getDiff(target.worktree.path, relativePath, staged, compareAgainstHead, oldRelativePath),
      maxContentBytes
    )
  }

  async getRuntimeGitBranchCompare(
    worktreeSelector: string,
    baseRef: string,
    admissionTier: GitAdmissionTier = 'interactive'
  ): Promise<GitBranchCompareResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).getBranchCompare(target.worktree.path, baseRef, {
      admissionTier
    })
  }

  async getRuntimeGitCommitCompare(
    worktreeSelector: string,
    commitId: string
  ): Promise<GitCommitCompareResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).getCommitCompare(target.worktree.path, commitId)
  }

  async getRuntimeGitBranchDiff(
    worktreeSelector: string,
    compare: { mergeBase: string; headOid: string },
    filePath: string,
    oldPath?: string,
    maxContentBytes?: number,
    encoding?: GitDiffEncodingOptions
  ): Promise<GitDiffResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath)
    const oldRelativePath = oldPath ? normalizeRuntimeGitRelativePath(oldPath) : undefined
    requireLocalRuntimeGitRoute(target)
    return assertGitDiffWithinTransportBudget(
      await getBranchDiff(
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
      maxContentBytes
    )
  }

  async getRuntimeGitCommitDiff(
    worktreeSelector: string,
    args: { commitOid: string; parentOid?: string | null; filePath: string; oldPath?: string },
    maxContentBytes?: number,
    encoding?: GitDiffEncodingOptions
  ): Promise<GitDiffResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeRelativePath(args.filePath)
    const oldRelativePath = args.oldPath ? normalizeRuntimeRelativePath(args.oldPath) : undefined
    return assertGitDiffWithinTransportBudget(
      await requireRuntimeGitProvider(target, {
        diffContent: { ...encoding, maxContentBytes }
      }).getCommitDiff(target.worktree.path, {
        commitOid: args.commitOid,
        parentOid: args.parentOid,
        filePath: relativePath,
        oldPath: oldRelativePath
      }),
      maxContentBytes
    )
  }

  async getRuntimeGitRemoteFileUrl(
    worktreeSelector: string,
    relativePath: string,
    line: number,
    endLine?: number
  ): Promise<string | null> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const normalizedRelativePath = normalizeRuntimeGitRelativePath(relativePath)
    return requireRuntimeGitProvider(target).getRemoteFileUrl(
      target.worktree.path,
      normalizedRelativePath,
      line,
      endLine
    )
  }

  async getRuntimeGitRemoteCommitUrl(
    worktreeSelector: string,
    sha: string
  ): Promise<string | null> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).getRemoteCommitUrl(target.worktree.path, sha)
  }

  async getRuntimeGitRemoteRepoLink(worktreeSelector: string): Promise<RemoteRepoWebLink | null> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    // Looked up when the row menu opens, so it must not boot a stopped WSL distro (E9).
    await assertRuntimeReadWslDistroRunning(target, localGitOptionsForTarget(target).wslDistro)
    return requireRuntimeGitProvider(target).getRemoteRepoLink(target.worktree.path)
  }

  async getRuntimeGitBlame(
    worktreeSelector: string,
    filePath: string,
    knownHeadOid?: string
  ): Promise<GitBlameResult> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    return requireRuntimeGitProvider(target).getBlame(
      target.worktree.path,
      normalizeRuntimeGitRelativePath(filePath),
      knownHeadOid
    )
  }
}
