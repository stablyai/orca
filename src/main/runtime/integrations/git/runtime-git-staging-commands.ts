import type { GitWorktreeChange } from '../../../../shared/git/paths/git-worktree-change'
import { validateWorktreeChange } from '../../../git/source-control/git-pathspec'
import type {
  GitStageWorktreeScope,
  GitStageWorktreeScopeReceipt
} from '../../../../shared/git/paths/git-stage-worktree-scope'
import {
  localGitOptionsForTarget,
  type RuntimeGitTarget,
  normalizeRuntimeGitRelativePath,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'
import type { ConflictResolution } from '../../../../shared/source-control/listing/source-control-entry-actions'
import type { DiscardStagedReceipt } from '../../../../shared/source-control/listing/source-control-discard-all-sequence'

// Both rename names come from Git. A backslash in a POSIX filename is literal.
function normalizeChange(change: GitWorktreeChange, target: RuntimeGitTarget): GitWorktreeChange {
  if (typeof change === 'string') {
    return normalizeRuntimeGitRelativePath(change)
  }
  const { path } = target.worktree
  return validateWorktreeChange(change, path, localGitOptionsForTarget(target), (p) =>
    normalizeRuntimeGitRelativePath(p, path)
  )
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
    filePaths: GitWorktreeChange[],
    scope?: GitStageWorktreeScope
  ): Promise<{ ok: true } & Partial<GitStageWorktreeScopeReceipt>> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePaths = filePaths.map((path) => normalizeChange(path, target))
    // Why: every provider throws when its host did not run the scoped stage, so success is a receipt.
    await requireRuntimeGitProvider(target).bulkStageFiles(
      target.worktree.path,
      relativePaths,
      scope
    )
    return scope ? { ok: true, stagedScope: scope } : { ok: true }
  }

  async bulkUnstageRuntimeGitPaths(
    worktreeSelector: string,
    filePaths: string[]
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path))
    await requireRuntimeGitProvider(target).bulkUnstageFiles(target.worktree.path, relativePaths)
    return { ok: true }
  }

  async bulkDiscardRuntimeGitPaths(
    worktreeSelector: string,
    filePaths: GitWorktreeChange[],
    stagedPaths?: string[]
  ): Promise<{ ok: true } & Partial<DiscardStagedReceipt>> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const provider = requireRuntimeGitProvider(target)
    if (stagedPaths) {
      const relativeStagedPaths = stagedPaths.map((path) => normalizeRuntimeGitRelativePath(path))
      const result = await provider.discardStagedChanges(target.worktree.path, relativeStagedPaths)
      return { ok: true, discardedStaged: true, ...result }
    }
    const relativePaths = filePaths.map((path) => normalizeChange(path, target))
    await provider.bulkDiscardChanges(target.worktree.path, relativePaths)
    return { ok: true }
  }

  async discardRuntimeGitPath(
    worktreeSelector: string,
    filePath: GitWorktreeChange
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const relativePath = normalizeChange(filePath, target)
    await requireRuntimeGitProvider(target).discardChanges(target.worktree.path, relativePath)
    return { ok: true }
  }
}
