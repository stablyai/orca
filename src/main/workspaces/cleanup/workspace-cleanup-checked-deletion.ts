import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  queueWorkspaceArchive,
  queueWorkspaceDelete
} from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { errorMessage } from '../../../shared/errors/error-message'
import type { WorkspaceCleanupEvaluation } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupRunRow } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { readWorktreeBotItemsCleanupHolds } from './workspace-cleanup-bot-item-holds'
import {
  hasBotOrchestrationHold,
  readBotOrchestrationSnapshot
} from './workspace-cleanup-bot-orchestration'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import type { BotAutomationIndex } from './workspace-cleanup-bot-holds'

export function describeRemovalError(error: unknown): string {
  return errorMessage(error).split(/\r?\n/)[0] || 'Removal failed.'
}

export type RemovalOutcome = Pick<
  WorkspaceCleanupRunRow,
  'outcome' | 'reason' | 'keepCause' | 'waiting' | 'keptOnRecheck' | 'branchKept' | 'error'
>

export async function deleteCheckedWorkspace(args: {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  workspace: WorkspaceCleanupWorkspace
  recheck: Extract<WorkspaceCleanupEvaluation, { action: 'delete' | 'archive' }>
  checkBotHolds: boolean
  readAutomationIndex: () => BotAutomationIndex
  signal?: AbortSignal
}): Promise<RemovalOutcome> {
  const { runtime, store, workspace, recheck, checkBotHolds, readAutomationIndex, signal } = args
  if (signal?.aborted) {
    return { outcome: 'failed', error: 'Cleanup stopped before removing this workspace.' }
  }
  const selector = `id:${workspace.ref.worktreeId}`
  try {
    if (checkBotHolds) {
      const { worktreeId, repoId, path } = workspace.ref
      const readOrchestration = () =>
        readBotOrchestrationSnapshot({
          getOrchestrationDb: () => runtime.getExistingOrchestrationDb(),
          worktreeIds: [worktreeId],
          bots: [],
          records: null
        })
      const beforeItems = readOrchestration()
      const beforeEvidence =
        beforeItems.status === 'ok' ? beforeItems.byWorktreeId.get(worktreeId) : undefined
      const kept = (keepCause: RemovalOutcome['keepCause']): RemovalOutcome => ({
        outcome: 'kept',
        keepCause,
        keptOnRecheck: true
      })
      if (beforeItems.status === 'unverified') {
        return kept('bot-storage-unverified')
      }
      if (hasBotOrchestrationHold(beforeEvidence)) {
        return kept('bot-work-active')
      }
      const items = await readWorktreeBotItemsCleanupHolds({
        store,
        runtime,
        prCache: store.getGitHubCache().pr,
        worktrees: [workspace.ref],
        repos: new Map([[repoId, workspace.repo]]),
        orchestrationSnapshot: beforeItems
      })
      if (signal?.aborted) {
        return { outcome: 'failed', error: 'Cleanup stopped before removing this workspace.' }
      }
      if (items.status === 'unverified') {
        return kept('bot-storage-unverified')
      }
      if (items.status === 'ok') {
        if (items.dispatches.size || items.prsLower.size || items.automations.size) {
          return kept('bot-work-active')
        }
        if (items.heldWorktreePaths.has(path)) {
          return kept('bot-workspace-shared')
        }
      }
      // Bot Items are read off-thread. A new dispatch may have escaped that lookup.
      const current = readOrchestration()
      if (current.status === 'unverified') {
        return kept('bot-storage-unverified')
      }
      const evidence = current.status === 'ok' ? current.byWorktreeId.get(worktreeId) : undefined
      const checkedDispatches = new Set(beforeEvidence?.dispatchIds)
      if (
        hasBotOrchestrationHold(evidence) ||
        evidence?.dispatchIds.some((id) => !checkedDispatches.has(id))
      ) {
        return kept('bot-work-active')
      }
      if (readAutomationIndex().recurringTargetWorktreeIds.has(worktreeId)) {
        return kept('bot-workspace-shared')
      }
    }
    // Only reachable once WORKSPACE_ARCHIVE_SUPPORTED is on; archive keeps the branch and the row.
    if (recheck.action === 'archive') {
      const hostId = workspace.ref.executionHostId
      const archived = await queueWorkspaceArchive(runtime, selector, hostId, () =>
        runtime.archiveManagedWorktree(selector, hostId ? { hostId } : {})
      )
      return { outcome: 'archived', reason: recheck.reason, branchKept: archived.branch }
    }
    // Never forced: Git's own dirty-checkout refusal stays the last guard.
    const result = await queueWorkspaceDelete(
      runtime,
      selector,
      workspace.ref.executionHostId,
      {},
      (removal) =>
        runtime.removeManagedWorktree(selector, { ...removal, waitForBackgroundRemoval: true })
    )
    return {
      outcome: 'removed',
      reason: recheck.reason,
      ...(result.preservedBranch ? { branchKept: result.preservedBranch.branchName } : {})
    }
  } catch (error) {
    return { outcome: 'failed', error: describeRemovalError(error) }
  }
}
