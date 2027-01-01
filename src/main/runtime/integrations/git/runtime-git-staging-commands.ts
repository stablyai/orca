import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getGitCurrentBranchNameStrict } from '#shared/git/refs/git-current-branch'
import type {
  GitStageWorktreeScope,
  GitStageWorktreeScopeReceipt
} from '#shared/git/paths/git-stage-worktree-scope'
import { GIT_STAGE_BRANCH_CHANGED_ERROR } from '#shared/rpc-contract/source-control/git-core-params'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { gitReadOptionsForWorktree } from '../../../git/command-runner/git-runtime-options'
import {
  localGitOptionsForTarget,
  normalizeRuntimeGitRelativePath,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost,
  type RuntimeGitTarget
} from './runtime-git-command-target'
import type { ConflictResolution } from '#shared/source-control/listing/source-control-entry-actions'
import {
  keepDiscardDirectoryMarker,
  type BulkDiscardReply
} from '#shared/source-control/listing/source-control-discard-all-sequence'

async function assertExpectedBranch(
  target: RuntimeGitTarget,
  expectedBranch: string | undefined
): Promise<void> {
  if (!expectedBranch) {
    return
  }
  const currentBranch =
    target.executionHostId === LOCAL_EXECUTION_HOST_ID
      ? await getGitCurrentBranchNameStrict((args) =>
          gitExecFileAsync(
            args,
            gitReadOptionsForWorktree(target.worktree.path, localGitOptionsForTarget(target))
          )
        )
      : ((
          await requireRuntimeGitProvider(target).getStatus(target.worktree.path, {
            admissionTier: 'interactive',
            includeLineStats: false
          })
        ).branch ?? null)
  if (currentBranch !== expectedBranch) {
    throw new Error(GIT_STAGE_BRANCH_CHANGED_ERROR)
  }
}

export class RuntimeGitStagingCommands {
  constructor(private readonly host: RuntimeGitCommandHost) {}

  async stageRuntimeGitPath(
    worktreeSelector: string,
    filePath: string,
    expectedBranch?: string
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    await assertExpectedBranch(target, expectedBranch)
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

  async unstageRuntimeGitPath(
    worktreeSelector: string,
    filePath: string,
    expectedBranch?: string
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    await assertExpectedBranch(target, expectedBranch)
    const relativePath = normalizeRuntimeGitRelativePath(filePath, target)
    await requireRuntimeGitProvider(target).unstageFile(target.worktree.path, relativePath)
    return { ok: true }
  }

  async bulkStageRuntimeGitPaths(
    worktreeSelector: string,
    filePaths: string[],
    scope?: GitStageWorktreeScope,
    expectedBranch?: string
  ): Promise<{ ok: true } & Partial<GitStageWorktreeScopeReceipt>> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    await assertExpectedBranch(target, expectedBranch)
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path, target))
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
    filePaths: string[],
    expectedBranch?: string
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    await assertExpectedBranch(target, expectedBranch)
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path, target))
    await requireRuntimeGitProvider(target).bulkUnstageFiles(target.worktree.path, relativePaths)
    return { ok: true }
  }

  async bulkDiscardRuntimeGitPaths(
    worktreeSelector: string,
    filePaths: string[],
    stagedPaths?: string[]
  ): Promise<{ ok: true } & BulkDiscardReply> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
    const provider = requireRuntimeGitProvider(target)
    if (stagedPaths) {
      const relativeStagedPaths = stagedPaths.map((path) =>
        normalizeRuntimeGitRelativePath(path, target)
      )
      const result = await provider.discardStagedChanges(target.worktree.path, relativeStagedPaths)
      return { ok: true, discardedStaged: true, ...result }
    }
    const relativePaths = filePaths.map((path) =>
      keepDiscardDirectoryMarker(path, normalizeRuntimeGitRelativePath(path, target))
    )
    const { refused } = await provider.bulkDiscardChanges(
      target.worktree.path,
      relativePaths,
      await this.host.getOtherProjectsInside?.(target.worktree)
    )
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
    const relativePath = keepDiscardDirectoryMarker(
      filePath,
      normalizeRuntimeGitRelativePath(filePath, target)
    )
    await requireRuntimeGitProvider(target).discardChanges(
      target.worktree.path,
      relativePath,
      await this.host.getOtherProjectsInside?.(target.worktree)
    )
    return { ok: true }
  }
}
