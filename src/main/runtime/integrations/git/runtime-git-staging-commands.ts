import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  GitStageWorktreeScope,
  GitStageWorktreeScopeReceipt
} from '../../../../shared/git/paths/git-stage-worktree-scope'
import {
  localGitOptionsForTarget,
  normalizeRuntimeGitRelativePath,
  readRuntimeSharedLinkPaths,
  requireRuntimeGitProvider,
  type RuntimeGitCommandHost
} from './runtime-git-command-target'
import type { ConflictResolution } from '../../../../shared/source-control/listing/source-control-entry-actions'
import type { BulkDiscardReply } from '../../../../shared/source-control/listing/source-control-discard-all-sequence'

import { carryLocalWorkingTreeChanges } from '../../../git/source-control/mutations/carry-working-tree-changes'
import { WorktreeCreateIdempotencyLedger } from '../../workspaces/creation/worktree-create-idempotency'
import type { WorkingTreeCarryResult } from '../../../../shared/git/working-tree-carry/working-tree-carry-result'

export class RuntimeGitStagingCommands {
  private readonly carryResults = new WorktreeCreateIdempotencyLedger()

  constructor(private readonly host: RuntimeGitCommandHost) {}

  carryRuntimeWorkingTreeChanges(
    sourceSelector: string,
    targetSelector: string,
    {
      targetInstanceId,
      ...request
    }: { clientMutationId: string; replayOnly?: boolean; targetInstanceId?: string }
  ): Promise<WorkingTreeCarryResult> {
    return this.carryResults.run(
      {
        ...request,
        scope: 'git.carryWorkingTreeChanges',
        payload: { sourceSelector, targetSelector, targetInstanceId }
      },
      () => this.startWorkingTreeCarry(sourceSelector, targetSelector, targetInstanceId)
    )
  }

  private async startWorkingTreeCarry(
    sourceSelector: string,
    targetSelector: string,
    targetInstanceId: string | undefined
  ): Promise<WorkingTreeCarryResult> {
    const [sourceResult, targetResult] = await Promise.allSettled([
      this.host.resolveRuntimeGitTarget(sourceSelector),
      this.host.resolveRuntimeGitTarget(targetSelector)
    ])
    if (sourceResult.status !== 'fulfilled' || targetResult.status !== 'fulfilled') {
      return { ok: false, reason: 'worktree_unavailable' }
    }
    const { value: source } = sourceResult
    const { value: target } = targetResult
    if (
      source.executionHostId !== target.executionHostId ||
      target.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      source.worktree.repoId !== target.worktree.repoId ||
      source.worktree.id === target.worktree.id ||
      (targetInstanceId && target.worktree.instanceId !== targetInstanceId)
    ) {
      return { ok: false, reason: 'worktree_unavailable' }
    }
    return carryLocalWorkingTreeChanges(
      source.worktree.path,
      target.worktree.path,
      { ...localGitOptionsForTarget(target), admissionTier: 'interactive' },
      () => readRuntimeSharedLinkPaths(target, 'stage')
    )
  }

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
    scope?: GitStageWorktreeScope
  ): Promise<{ ok: true } & Partial<GitStageWorktreeScopeReceipt>> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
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
    filePaths: string[]
  ): Promise<{ ok: true }> {
    const target = await this.host.resolveRuntimeGitTarget(worktreeSelector)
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
    const relativePaths = filePaths.map((path) => normalizeRuntimeGitRelativePath(path, target))
    const { refused } = await provider.bulkDiscardChanges(target.worktree.path, relativePaths)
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
