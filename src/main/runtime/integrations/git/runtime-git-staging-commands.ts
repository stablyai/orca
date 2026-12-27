import type {
  GitStageWorktreeScope,
  GitStageWorktreeScopeReceipt
} from '../../../../shared/git/paths/git-stage-worktree-scope'
import {
  localGitOptionsForTarget,
  normalizeRuntimeGitRelativePath,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'
import { gitRepoRootFor, isWorktreeRootPath } from './runtime-git-repo-path'
import type { ConflictResolution } from '../../../../shared/source-control/listing/source-control-entry-actions'
import type { BulkDiscardReply } from '../../../../shared/source-control/listing/source-control-discard-all-sequence'

/**
 * A write to a repository inside the workspace reads that repository's own config: the outer
 * workspace's shared links must not decide which of its files a stage-all excludes. The resolved
 * root decides, so `repoPath: '.'` keeps the root repository's policy.
 */
async function nestedWriteProvider(
  worktreePath: string,
  repoPath: string | undefined,
  root: string
): Promise<{ nestedRepository: true } | undefined> {
  if (repoPath === undefined || repoPath === '') {
    return undefined
  }
  return (await isWorktreeRootPath(worktreePath, root)) ? undefined : { nestedRepository: true }
}

export class RuntimeGitStagingCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  async stageRuntimeGitPath(worktreeSelector: string, filePath: string): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath, target)
    await requireRuntimeGitProvider(target).stageFile(target.worktree.path, relativePath)
    return { ok: true }
  }

  async resolveRuntimeGitConflict(
    worktreeSelector: string,
    filePath: string,
    resolution: ConflictResolution
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath, target)
    await requireRuntimeGitProvider(target).resolveConflict(
      target.worktree.path,
      relativePath,
      resolution
    )
    return { ok: true }
  }

  async unstageRuntimeGitPath(worktreeSelector: string, filePath: string): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath, target)
    await requireRuntimeGitProvider(target).unstageFile(target.worktree.path, relativePath)
    return { ok: true }
  }

  async bulkStageRuntimeGitPaths(
    worktreeSelector: string,
    filePaths: string[],
    scope?: GitStageWorktreeScope,
    repoPath?: string
  ): Promise<{ ok: true } & Partial<GitStageWorktreeScopeReceipt>> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const root = await gitRepoRootFor(
      target.worktree.path,
      repoPath,
      localGitOptionsForTarget(target)
    )
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path, target))
    // Why: every provider throws when its host did not run the scoped stage, so success is a receipt.
    await requireRuntimeGitProvider(
      target,
      await nestedWriteProvider(target.worktree.path, repoPath, root)
    ).bulkStageFiles(root, relativePaths, scope)
    return scope ? { ok: true, stagedScope: scope } : { ok: true }
  }

  async bulkUnstageRuntimeGitPaths(
    worktreeSelector: string,
    filePaths: string[],
    repoPath?: string
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const root = await gitRepoRootFor(
      target.worktree.path,
      repoPath,
      localGitOptionsForTarget(target)
    )
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path, target))
    await requireRuntimeGitProvider(
      target,
      await nestedWriteProvider(target.worktree.path, repoPath, root)
    ).bulkUnstageFiles(root, relativePaths)
    return { ok: true }
  }

  async bulkDiscardRuntimeGitPaths(
    worktreeSelector: string,
    filePaths: string[],
    stagedPaths?: string[],
    repoPath?: string
  ): Promise<{ ok: true } & BulkDiscardReply> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const root = await gitRepoRootFor(
      target.worktree.path,
      repoPath,
      localGitOptionsForTarget(target)
    )
    const provider = requireRuntimeGitProvider(
      target,
      await nestedWriteProvider(target.worktree.path, repoPath, root)
    )
    if (stagedPaths) {
      const relativeStagedPaths = stagedPaths.map((path) =>
        normalizeRuntimeGitRelativePath(path, target)
      )
      const result = await provider.discardStagedChanges(root, relativeStagedPaths)
      return { ok: true, discardedStaged: true, ...result }
    }
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path, target))
    const { refused } = await provider.bulkDiscardChanges(root, relativePaths)
    return {
      ok: true,
      refused: refused.map(({ path, reason }) => ({
        path: filePaths[relativePaths.indexOf(path)],
        reason
      }))
    }
  }

  async discardRuntimeGitPath(worktreeSelector: string, filePath: string): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath, target)
    await requireRuntimeGitProvider(target).discardChanges(target.worktree.path, relativePath)
    return { ok: true }
  }
}
