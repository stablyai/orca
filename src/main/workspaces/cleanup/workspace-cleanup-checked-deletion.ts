import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  deleteLostContact,
  observeTerminals,
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { errorMessage } from '../../../shared/errors/error-message'
import { jjDirectoryPresence } from '../../jj/jj-checkout-classifier'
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

/**
 * Whether cleanup must keep this checkout because jj may manage it. Cleanup's removal is Git's; it
 * would delete a jj workspace's files and leave jj still tracking it. A `.jj` directory that cannot
 * be inspected in time counts as present, so an uncertain answer keeps the checkout.
 */
export async function mayBeJjWorkspace(path: string, signal?: AbortSignal): Promise<boolean> {
  const presence = await waitForPromiseWithSignal(
    jjDirectoryPresence(path),
    AbortSignal.any([AbortSignal.timeout(5_000), ...(signal ? [signal] : [])])
  ).catch(() => 'unknown' as const)
  return presence !== 'absent'
}

export async function deleteCheckedWorkspace(args: {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  workspace: WorkspaceCleanupWorkspace
  recheck: Extract<WorkspaceCleanupEvaluation, { action: 'delete' | 'archive' }>
  readAutomationIndex: () => BotAutomationIndex
  signal?: AbortSignal
}): Promise<RemovalOutcome> {
  const { runtime, store, workspace, recheck, readAutomationIndex, signal } = args
  const { worktreeId, repoId, path, executionHostId } = workspace.ref
  const selector = `id:${worktreeId}`
  // Cleanup only collects checkouts owned by this execution host.
  const hostId = executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const run = async (): Promise<RemovalOutcome> => {
    assertCleanupRunning(signal)
    // Checked first so no await separates the bot and automation rechecks below from the removal.
    const keepForJj = await mayBeJjWorkspace(path, signal)
    assertCleanupRunning(signal)
    if (keepForJj) {
      throw new WorkspaceCleanupHold('jujutsu-workspace')
    }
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
    // Never forced: Git's own dirty-checkout refusal stays the last guard.
    const result = await runtime.removeManagedWorktree(selector, {
      hostId,
      waitForBackgroundRemoval: true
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
