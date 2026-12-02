import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  deleteLostContact,
  observeTerminals,
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { errorMessage } from '../../../shared/errors/error-message'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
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

class WorkspaceCleanupHold extends Error {
  constructor(readonly keepCause: NonNullable<RemovalOutcome['keepCause']>) {
    super(keepCause)
  }
}

function assertCleanupRunning(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error('Cleanup stopped before removing this workspace.')
  }
}

export async function deleteCheckedWorkspace(args: {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  workspace: WorkspaceCleanupWorkspace
  recheck: Extract<WorkspaceCleanupEvaluation, { action: 'delete' | 'archive' }>
  wasDedicatedBotWorkspace: boolean
  readAutomationIndex: () => BotAutomationIndex
  signal?: AbortSignal
}): Promise<RemovalOutcome> {
  const {
    runtime,
    store,
    workspace,
    recheck,
    wasDedicatedBotWorkspace,
    readAutomationIndex,
    signal
  } = args
  const { worktreeId, repoId, path, executionHostId } = workspace.ref
  const selector = `id:${worktreeId}`
  // Cleanup only collects checkouts owned by this execution host.
  const hostId = executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const run = async (): Promise<RemovalOutcome> => {
    assertCleanupRunning(signal)
    if (wasDedicatedBotWorkspace || workspace.hasDedicatedBotProvenance) {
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
      if (beforeItems.status === 'unverified') {
        throw new WorkspaceCleanupHold('bot-storage-unverified')
      }
      if (hasBotOrchestrationHold(beforeEvidence)) {
        throw new WorkspaceCleanupHold('bot-work-active')
      }
      const items = await readWorktreeBotItemsCleanupHolds({
        store,
        runtime,
        prCache: store.getGitHubCache().pr,
        worktrees: [workspace.ref],
        repos: new Map([[repoId, workspace.repo]]),
        orchestrationSnapshot: beforeItems
      })
      assertCleanupRunning(signal)
      if (items.status === 'unverified') {
        throw new WorkspaceCleanupHold('bot-storage-unverified')
      }
      if (items.status === 'ok') {
        if (items.dispatches.size || items.prsLower.size || items.automations.size) {
          throw new WorkspaceCleanupHold('bot-work-active')
        }
        if (items.heldWorktreePaths.has(path)) {
          throw new WorkspaceCleanupHold('bot-workspace-shared')
        }
      }
      // Bot Items are read off-thread. A new dispatch may have escaped that lookup.
      const current = readOrchestration()
      if (current.status === 'unverified') {
        throw new WorkspaceCleanupHold('bot-storage-unverified')
      }
      const evidence = current.status === 'ok' ? current.byWorktreeId.get(worktreeId) : undefined
      const checkedDispatches = new Set(beforeEvidence?.dispatchIds)
      if (
        hasBotOrchestrationHold(evidence) ||
        evidence?.dispatchIds.some((id) => !checkedDispatches.has(id))
      ) {
        throw new WorkspaceCleanupHold('bot-work-active')
      }
      if (readAutomationIndex().recurringTargetWorktreeIds.has(worktreeId)) {
        throw new WorkspaceCleanupHold('bot-workspace-shared')
      }
    }
    if (recheck.action === 'archive') {
      const archived = await runtime.archiveManagedWorktree(selector, { hostId })
      return { outcome: 'archived', reason: recheck.reason, branchKept: archived.branch }
    }
    // Never forced: Git's own dirty-checkout refusal stays the last guard.
    const result = await runtime.removeManagedWorktree(selector, {
      hostId,
      waitForBackgroundRemoval: true
    })
    return {
      outcome: 'removed',
      reason: recheck.reason,
      ...(result.preservedBranch ? { branchKept: result.preservedBranch.branchName } : {})
    }
  }
  try {
    assertCleanupRunning(signal)
    return await runWorkspaceLifecycleCommand(
      runtime.workspaceLifecycle,
      workspaceLifecycleKey(hostId, worktreeId),
      {
        kind: 'delete',
        run,
        lostContact: deleteLostContact,
        observe: observeTerminals(runtime, selector),
        // A manual removal must not join a cleanup that can be vetoed.
        delete: { key: `cleanup:${recheck.action}`, force: false, label: worktreeId }
      }
    )
  } catch (error) {
    // A veto must reject the queued command so it does not settle as a completed deletion.
    if (error instanceof WorkspaceCleanupHold) {
      return { outcome: 'kept', keepCause: error.keepCause, keptOnRecheck: true }
    }
    return { outcome: 'failed', error: describeRemovalError(error) }
  }
}
