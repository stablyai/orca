import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  deleteLostContact,
  observeTerminals,
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { errorMessage } from '../../../shared/errors/error-message'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { keptCheckoutCertainty } from '../../../shared/worktree/create-types'
import type { WorkspaceCleanupEvaluation } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupRunRow } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import {
  collectWorktreeBotItemsCleanupQuery,
  readBotItemsCleanupHolds
} from './workspace-cleanup-bot-item-holds'
import {
  hasBotOrchestrationHold,
  readBotOrchestrationSnapshot,
  type BotOrchestrationSnapshot
} from './workspace-cleanup-bot-orchestration'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import type { BotAutomationIndex } from './workspace-cleanup-bot-holds'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'

export function describeRemovalError(error: unknown): string {
  return errorMessage(error).split(/\r?\n/)[0] || 'Removal failed.'
}

export type RemovalOutcome = Pick<
  WorkspaceCleanupRunRow,
  | 'outcome'
  | 'reason'
  | 'keepCause'
  | 'waiting'
  | 'keptOnRecheck'
  | 'branchKept'
  | 'branchHeadKept'
  | 'error'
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
  readAutomationIndex: () => BotAutomationIndex
  signal?: AbortSignal
  verifyDiscard?: (worktree: GitWorktreeInfo) => Promise<void>
}): Promise<RemovalOutcome> {
  const { runtime, store, workspace, recheck, readAutomationIndex, signal } = args
  const { worktreeId, repoId, path, executionHostId } = workspace.ref
  const selector = `id:${worktreeId}`
  // Cleanup only collects checkouts owned by this execution host.
  const hostId = executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const run = async (): Promise<RemovalOutcome> => {
    assertCleanupRunning(signal)
    const readOrchestration = () =>
      readBotOrchestrationSnapshot({
        getOrchestrationDb: () => runtime.getExistingOrchestrationDb(),
        worktreeIds: [worktreeId],
        bots: [],
        records: null
      })
    const queryFor = (orchestrationSnapshot: BotOrchestrationSnapshot) =>
      collectWorktreeBotItemsCleanupQuery({
        store,
        prCache: store.getGitHubCache().pr,
        worktrees: [workspace.ref],
        repos: new Map([[repoId, workspace.repo]]),
        orchestrationSnapshot
      })
    const beforeItems = readOrchestration()
    if (beforeItems.status === 'unverified') {
      throw new WorkspaceCleanupHold('bot-storage-unverified')
    }
    if (
      beforeItems.status === 'ok' &&
      hasBotOrchestrationHold(beforeItems.byWorktreeId.get(worktreeId))
    ) {
      throw new WorkspaceCleanupHold('bot-work-active')
    }
    const itemHost = runtime.botItems
    const itemProfile = itemHost ? getProfileUserDataPath() : undefined
    const itemWrites = itemHost?.itemWrites.value
    const checkedQuery = queryFor(beforeItems)
    const items = await readBotItemsCleanupHolds({
      ...checkedQuery,
      existingStore: itemHost ? () => itemHost.existingStore(false) : undefined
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
    // Verify that neither the worker's item snapshot nor its lookup keys changed across the await.
    const current = readOrchestration()
    if (current.status === 'unverified') {
      throw new WorkspaceCleanupHold('bot-storage-unverified')
    }
    if (current.status === 'ok' && hasBotOrchestrationHold(current.byWorktreeId.get(worktreeId))) {
      throw new WorkspaceCleanupHold('bot-work-active')
    }
    if (
      JSON.stringify(checkedQuery) !== JSON.stringify(queryFor(current)) ||
      runtime.botItems !== itemHost ||
      itemHost?.itemWrites.value !== itemWrites ||
      (itemHost && itemProfile !== getProfileUserDataPath())
    ) {
      throw new WorkspaceCleanupHold('bot-storage-unverified')
    }
    if (readAutomationIndex().recurringTargetWorktreeIds.has(worktreeId)) {
      throw new WorkspaceCleanupHold('bot-workspace-shared')
    }
    if (recheck.action === 'archive') {
      const archived = await runtime.archiveManagedWorktree(selector, { hostId })
      return { outcome: 'archived', reason: recheck.reason, branchKept: archived.branch }
    }
    const discarding = recheck.discardLocalChanges === true
    if (discarding && !args.verifyDiscard) {
      throw new Error('Automatic discard requires a fresh inactivity and checkout check.')
    }
    const result = await runtime.removeManagedWorktree(selector, {
      hostId,
      waitForBackgroundRemoval: true,
      ...(discarding && args.verifyDiscard
        ? {
            force: true,
            deleteBranch: false,
            cleanupDiscardGuard: {
              key: `${workspace.identity}:${workspace.input.git.localBranch?.head ?? workspace.input.git.detachedHead}`,
              check: args.verifyDiscard
            }
          }
        : {})
    })
    if (result.replacementCheckoutAtPath) {
      const error =
        keptCheckoutCertainty(result) === 'unconfirmed'
          ? "Couldn't check with Git, so cleanup didn't finish."
          : 'A replacement checkout appeared at this path, so the workspace was kept.'
      return { outcome: 'failed', reason: recheck.reason, error }
    }
    return {
      outcome: 'removed',
      reason: recheck.reason,
      ...(discarding && workspace.input.git.detachedHead
        ? { branchHeadKept: workspace.input.git.detachedHead }
        : {}),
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
