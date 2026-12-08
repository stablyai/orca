import type {
  GitStageWorktreeScope,
  GitStageWorktreeScopeReceipt
} from '../../../../shared/git/paths/git-stage-worktree-scope'
import {
  normalizeRuntimeGitRelativePath,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'
import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'
import { gitRepoRootFor } from './runtime-git-repo-path'
import type { ConflictResolution } from '../../../../shared/source-control/listing/source-control-entry-actions'

/**
 * The repository root one write addresses, proven inside the worktree on disk. The lexical check
 * in `gitRepoRootFor` cannot see a symlink that leaves the workspace, and a write through one
 * would stage or discard files outside it; the read paths keep their cheaper lexical rule.
 * @param worktreePath the resolved worktree root
 * @param repoPath root-relative repository path; absent or empty is the worktree itself
 * @returns the same root `gitRepoRootFor` returns (the link path, not its target)
 * @throws `invalid_repo_path` when the path exists but resolves outside the worktree
 */
async function writeRepoRootFor(
  worktreePath: string,
  repoPath: string | undefined
): Promise<string> {
  const root = gitRepoRootFor(worktreePath, repoPath)
  if (repoPath === undefined || repoPath === '') {
    return root
  }
  const [realWorktree, realRoot] = await Promise.all([realpath(worktreePath), realpath(root)])
  if (realRoot !== realWorktree && !realRoot.startsWith(`${realWorktree}${sep}`)) {
    throw new Error('invalid_repo_path')
  }
  return root
}

export class RuntimeGitStagingCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  async stageRuntimeGitPath(worktreeSelector: string, filePath: string): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath)
    await requireRuntimeGitProvider(target).stageFile(target.worktree.path, relativePath)
    return { ok: true }
  }

  async resolveRuntimeGitConflict(
    worktreeSelector: string,
    filePath: string,
    resolution: ConflictResolution
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath)
    await requireRuntimeGitProvider(target).resolveConflict(
      target.worktree.path,
      relativePath,
      resolution
    )
    return { ok: true }
  }

  async unstageRuntimeGitPath(worktreeSelector: string, filePath: string): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath)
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
    const root = await writeRepoRootFor(target.worktree.path, repoPath)
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path))
    // Why: every provider throws when its host did not run the scoped stage, so success is a receipt.
    await requireRuntimeGitProvider(target).bulkStageFiles(root, relativePaths, scope)
    return scope ? { ok: true, stagedScope: scope } : { ok: true }
  }

  async bulkUnstageRuntimeGitPaths(
    worktreeSelector: string,
    filePaths: string[],
    repoPath?: string
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const root = await writeRepoRootFor(target.worktree.path, repoPath)
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path))
    await requireRuntimeGitProvider(target).bulkUnstageFiles(root, relativePaths)
    return { ok: true }
  }

  async bulkDiscardRuntimeGitPaths(
    worktreeSelector: string,
    filePaths: string[],
    repoPath?: string
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const root = await writeRepoRootFor(target.worktree.path, repoPath)
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path))
    await requireRuntimeGitProvider(target).bulkDiscardChanges(root, relativePaths)
    return { ok: true }
  }

  async discardRuntimeGitPath(worktreeSelector: string, filePath: string): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeRuntimeGitRelativePath(filePath)
    await requireRuntimeGitProvider(target).discardChanges(target.worktree.path, relativePath)
    return { ok: true }
  }
}
