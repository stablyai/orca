import { cleanupGate, cleanupTarget } from '../removal/cleanup-gate'
import { profileDraftHolds } from '../removal/guarded-cleanup'
import { backgroundRemovalSettlement } from '../removal/worktree-background-removal'
import { pendingWorktreeRemovals } from '../removal/worktree-removal-table'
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
import { PreflightWorktreeLockError } from '../../../shared/worktree/removal/removal'
import type { WorkspaceCleanupEvaluation } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupRunRow } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { tagCleanupFailure } from '../../telemetry/bot-cleanup-outcomes'
import {
  collectWorktreeBotItemsCleanupQuery,
  readBotItemsCleanupHolds
} from './scan/workspace-cleanup-bot-item-holds'
import {
  hasBotOrchestrationHold,
  readBotOrchestrationSnapshot,
  type BotOrchestrationSnapshot
} from './scan/workspace-cleanup-bot-orchestration'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import type { BotAutomationIndex } from './scan/workspace-cleanup-bot-holds'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { mayWorktreeWorkStartDistro } from '../../git/worktrees/catalog/worktree-list-from-records'
import type { VerifiedMergedBranchHead } from '../../git/worktrees/worktree-operation-options'
import { worktreeBaseRefFamily } from '../../../shared/worktree/base-refs/base-ref'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { openWorkElsewhereBlocker, readCleanupOpenWork } from './workspace-cleanup-open-work'
import { readWorkspaceCleanupRemovalEvidence } from './workspace-cleanup-terminal-activity'
import {
  evaluateWithCleanupBlocker,
  withCleanupHostBlockers
} from './workspace-cleanup-host-evidence'
import { listCompanionCheckouts } from './scan/workspace-cleanup-companion-checkouts'
import { checkCleanupHiddenEdits } from './scan/workspace-cleanup-git-evidence'
import { readCleanupSession } from './workspace-cleanup-session-evidence'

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

function assertNoOrchestrationHold(snapshot: BotOrchestrationSnapshot, worktreeId: string): void {
  if (snapshot.status === 'unverified') {
    throw new WorkspaceCleanupHold('bot-storage-unverified')
  }
  if (snapshot.status === 'ok' && hasBotOrchestrationHold(snapshot.byWorktreeId.get(worktreeId))) {
    throw new WorkspaceCleanupHold('bot-work-active')
  }
}

function matchesConfiguredBaseBranch(baseRef: string | undefined, branchName: string): boolean {
  const trimmed = baseRef?.trim()
  if (!trimmed) {
    return false
  }
  const lowerBranch = branchName.toLowerCase()
  const family = worktreeBaseRefFamily(trimmed)
  if (family !== null) {
    return family.toLowerCase() === lowerBranch
  }
  if (trimmed.startsWith('refs/')) {
    return false
  }
  const lowerRef = trimmed.toLowerCase()
  return lowerRef === lowerBranch || lowerRef.endsWith(`/${lowerBranch}`)
}

function readVerifiedMergedBranchHead(
  workspace: WorkspaceCleanupWorkspace
): VerifiedMergedBranchHead | undefined {
  const mergedReview = workspace.input.git.merge?.mergedReview
  if (!mergedReview?.containsHead || !mergedReview.headOid) {
    return undefined
  }
  const branchName = workspace.ref.branch.replace(/^refs\/heads\//, '').trim()
  const headOid = mergedReview.headOid.trim()
  if (
    !branchName ||
    branchName === 'HEAD' ||
    !isFullGitObjectId(headOid) ||
    matchesConfiguredBaseBranch(workspace.repo.worktreeBaseRef, branchName)
  ) {
    return undefined
  }
  return { branchName, headOid }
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
  now: () => number
  /** Nobody asked for this run: `git worktree remove` looks into every linked folder, so it waits. */
  unattended?: boolean
  signal?: AbortSignal
}): Promise<RemovalOutcome> {
  const { runtime, store, workspace, recheck, readAutomationIndex, now, signal } = args
  const { worktreeId, repoId, path, executionHostId } = workspace.ref
  const selector = `id:${worktreeId}`
  // Cleanup only collects checkouts owned by this execution host.
  const hostId = executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const { target, checkOwner } = cleanupOwnership(runtime, store, workspace.ref)
  const runReserved = async (): Promise<RemovalOutcome> => {
    if (pendingWorktreeRemovals.ownsCheckout(worktreeId)) {
      throw new WorkspaceCleanupHold('removing')
    }
    await checkOwner()
    assertCleanupRunning(signal)
    const held = args.unattended && (await mayWorktreeWorkStartDistro(workspace.repo.path))
    if (held) {
      throw new WorkspaceCleanupHold(held === 'stopped' ? 'wsl-stopped' : 'git-unknown')
    }
    const readOrchestration = () =>
      readBotOrchestrationSnapshot({
        getOrchestrationDb: () => runtime.parts.orchestration.getExistingOrchestrationDb(),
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
    assertNoOrchestrationHold(beforeItems, worktreeId)
    const itemHost = runtime.parts.bots.botItems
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
    assertNoOrchestrationHold(current, worktreeId)
    if (
      JSON.stringify(checkedQuery) !== JSON.stringify(queryFor(current)) ||
      runtime.parts.bots.botItems !== itemHost ||
      itemHost?.itemWrites.value !== itemWrites ||
      (itemHost && itemProfile !== getProfileUserDataPath())
    ) {
      throw new WorkspaceCleanupHold('bot-storage-unverified')
    }
    const automationIndex = readAutomationIndex()
    if (automationIndex.status === 'unverified') {
      throw new WorkspaceCleanupHold('bot-storage-unverified')
    }
    if (automationIndex.recurringTargetWorktreeIds.has(worktreeId)) {
      throw new WorkspaceCleanupHold('bot-workspace-shared')
    }
    const readOpenWorkBlocker = async () =>
      openWorkElsewhereBlocker(
        store,
        workspace.ref,
        await readCleanupOpenWork(runtime, store, signal)
      )
    // A terminal can resume while removal waits for its turn and does its Git checks; read it again last.
    const beforePtyStop = async (): Promise<void> => {
      await checkOwner()
      const members = readWorktreeMetaForHost(store, worktreeId, hostId)?.taskFolderMembers
      const companions = listCompanionCheckouts({ path, taskFolderMembers: members })
      const checkouts = companions.map(({ member }) => member.checkoutPath)
      if (!workspace.input.git.missingCheckout) {
        checkouts.push(path)
      }
      for (const checkout of checkouts) {
        const hidden = await checkCleanupHiddenEdits(checkout, {
          signal,
          primary: checkout === path,
          unattended: args.unattended
        })
        assertCleanupRunning(signal)
        if (hidden) {
          throw new WorkspaceCleanupHold(hidden)
        }
      }
      const openWorkBlocker = await readOpenWorkBlocker()
      const evidence = await readWorkspaceCleanupRemovalEvidence(
        runtime,
        runtime.parts.overview,
        worktreeId
      )
      assertCleanupRunning(signal)
      if (!evidence) {
        throw new WorkspaceCleanupHold('terminal-unknown')
      }
      const evaluation = evaluateWithCleanupBlocker(
        withCleanupHostBlockers(
          workspace.input,
          evidence.summary,
          readCleanupSession(store, runtime, worktreeId)
        ),
        evidence.terminalBlocker ?? openWorkBlocker,
        workspace.policy,
        now()
      )
      if (evaluation.action === 'keep') {
        throw new WorkspaceCleanupHold(evaluation.cause)
      }
      // An open dispatch can keep an idle terminal alive without changing its process evidence.
      assertNoOrchestrationHold(readOrchestration(), worktreeId)
    }
    cleanupGate.bindRecheck(target, beforePtyStop)
    // A tab moved away during the stops was not stopped with the rest.
    const afterPtyStop = async (): Promise<void> => {
      const blocker = await readOpenWorkBlocker()
      if (blocker) {
        throw new WorkspaceCleanupHold(
          blocker === 'active-workspace' ? blocker : 'terminal-unknown'
        )
      }
    }
    if (recheck.action === 'archive') {
      const archived = await runtime.parts.workspaces.archiveManagedWorktree(selector, {
        hostId,
        beforePtyStop,
        afterPtyStop
      })
      return { outcome: 'archived', reason: recheck.reason, branchKept: archived.branch }
    }
    // Never forced: Git's dirty-checkout refusal, or removal's own clean recheck for submodule checkouts, stays the last guard.
    // Missing checkouts take stale-registration removal, which intentionally preserves local branches.
    const verifiedMergedBranch = workspace.input.git.missingCheckout
      ? undefined
      : readVerifiedMergedBranchHead(workspace)
    const result = await runtime.parts.workspaces.removeManagedWorktree(selector, {
      hostId,
      waitForBackgroundRemoval: true,
      beforePtyStop,
      ...(workspace.input.git.missingCheckout
        ? { requireMissingCheckout: true }
        : { afterPtyStop }),
      ...(verifiedMergedBranch ? { verifiedMergedBranch } : {})
    })
    if (result.replacementCheckoutAtPath) {
      const unconfirmed = keptCheckoutCertainty(result) === 'unconfirmed'
      const error = unconfirmed
        ? "Couldn't check with Git, so cleanup didn't finish."
        : 'A replacement checkout appeared at this path, so the workspace was kept.'
      return tagCleanupFailure(
        { outcome: 'failed', reason: recheck.reason, error },
        unconfirmed ? 'checkout_unconfirmed' : 'replacement_checkout'
      )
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
      runtime.parts.workspaces.workspaceLifecycle,
      workspaceLifecycleKey(hostId, worktreeId),
      {
        kind: 'delete',
        run: async () => {
          let release: () => void
          try {
            release = cleanupGate.reserve(target)
          } catch (error) {
            if (
              error instanceof Error &&
              (error.message === 'workspace_busy' || error.message === 'removal_in_progress')
            ) {
              throw new WorkspaceCleanupHold('active-workspace')
            }
            throw error
          }
          try {
            return await runReserved()
          } finally {
            try {
              await backgroundRemovalSettlement(worktreeId)
            } finally {
              release()
            }
          }
        },
        lostContact: deleteLostContact,
        observe: observeTerminals(runtime, selector),
        // A manual removal must not join a cleanup that can be vetoed.
        delete: {
          key: null,
          force: false,
          label: worktreeId
        }
      }
    )
  } catch (error) {
    // A veto must reject the queued command so it does not settle as a completed deletion.
    if (error instanceof PreflightWorktreeLockError) {
      return { outcome: 'kept', keepCause: 'locked-by-git', keptOnRecheck: true }
    }
    if (error instanceof WorkspaceCleanupHold) {
      return { outcome: 'kept', keepCause: error.keepCause, keptOnRecheck: true }
    }
    return tagCleanupFailure(
      { outcome: 'failed', error: describeRemovalError(error) },
      signal?.aborted ? 'aborted' : 'removal_failed'
    )
  }
}

function cleanupOwnership(
  runtime: OrcaRuntimeService,
  store: RuntimeStore,
  { worktreeId, path, executionHostId }: WorkspaceCleanupWorkspace['ref']
) {
  const hostId = executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const currentMeta = () => store.peekWorktreeMetaForHost?.(worktreeId, hostId)
  const instance = currentMeta()?.instanceId
  const target = cleanupTarget(worktreeId, hostId, instance, path)
  const checkOwner = async () => {
    const meta = currentMeta()
    if (meta?.isPinned) {
      throw new WorkspaceCleanupHold('pinned')
    }
    if (instance !== meta?.instanceId) {
      throw new WorkspaceCleanupHold('git-unknown')
    }
    const directory = store.getProfileStorageDirectory?.()
    if (directory) {
      const proof = await profileDraftHolds(directory).inspect(target)
      if (proof !== 'clear') {
        throw new WorkspaceCleanupHold(
          proof === 'held' ? 'unsaved-editor-changes' : 'bot-storage-unverified'
        )
      }
    }
    if (
      runtime.parts.orchestration
        .getExistingOrchestrationDb()
        ?.mailWakeAttempts.listMailWakeAttempts('inspect')
        .some((record) => record.worktreeId === worktreeId && !record.connectionId)
    ) {
      throw new WorkspaceCleanupHold('agent-running')
    }
  }
  return { target, checkOwner }
}
