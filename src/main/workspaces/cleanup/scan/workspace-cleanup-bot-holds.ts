// Fail-closed bot workspace provenance, safety holds, and lossless qualification.
import { isFinalAutomationRunStatus } from '#shared/automations/history/automation-run'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import type { PRCacheView } from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  getWorkspaceCleanupMergeReasons,
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupMergeEvidence
} from '#shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupEvaluationInput } from '#shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { knownHostInstallationId } from '../../../runtime/hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../../persistence/loading-store/user-data-path'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  hasManualNonBotParent,
  isHandedOverWorkspace,
  isLocalBotOwnerCreated,
  isWorktreeUnderBotHome,
  readLocalWorktreeMeta
} from './workspace-cleanup-bot-ownership'
import {
  hasBotOrchestrationHold,
  type BotOrchestrationSnapshot,
  type BotOrchestrationWorktreeEvidence
} from './workspace-cleanup-bot-orchestration'
import {
  collectWorktreePrItemRefs,
  hasOpenOrUnverifiedReviewHold,
  normalizePathForContainment,
  toWorktreeReviewView
} from './workspace-cleanup-bot-review-holds'
import { hasOpenAgent } from './workspace-cleanup-bot-open-agents'
import type { BotAutomationIndex } from './workspace-cleanup-bot-automation-index'

export {
  buildBotAutomationIndex,
  createPassBotAutomationIndex,
  type BotAutomationIndex
} from './workspace-cleanup-bot-automation-index'
export {
  buildHeldFileWorktreeIds,
  collectWorktreePrItemRefs,
  hasOpenOrUnverifiedReviewHold,
  normalizePathForContainment
} from './workspace-cleanup-bot-review-holds'
export { isWorktreeUnderBotHome } from './workspace-cleanup-bot-ownership'

export type BotItemsCleanupWorktreeHolds = {
  dispatches: ReadonlySet<string>
  prsLower: ReadonlySet<string>
  automations: ReadonlySet<string>
}

export type BotItemsCleanupHolds =
  | { status: 'absent' }
  | { status: 'unverified' }
  | {
      status: 'ok'
      dispatches: ReadonlySet<string>
      prsLower: ReadonlySet<string>
      automations: ReadonlySet<string>
      /** Per-checkout release-aware holds; absent when only a global query ran. */
      byWorktreePath?: ReadonlyMap<string, BotItemsCleanupWorktreeHolds>
      heldWorktreePaths: ReadonlySet<string>
      filePaths: readonly string[]
    }

export function botItemHoldsForWorktree(
  holds: Extract<BotItemsCleanupHolds, { status: 'ok' }>,
  path: string
): BotItemsCleanupWorktreeHolds {
  const scoped = holds.byWorktreePath?.get(normalizePathForContainment(path))
  return (
    scoped ?? {
      dispatches: holds.dispatches,
      prsLower: holds.prsLower,
      automations: holds.automations
    }
  )
}

export type BotWorkspaceEvaluationResult = {
  /** Blockers ALWAYS applied (including when a workspace is in a shared folder or under general rules). */
  blockers: WorkspaceCleanupBlocker[]
  /** True only when this workspace qualifies for the default-on `botWorkspaces` rule. */
  qualifiesForBotWorkspace: boolean
}

const DAY_MS = 24 * 60 * 60 * 1000
const BOT_WORKSPACE_SETTLED_MS = 7 * DAY_MS

const LOSSY_GIT_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'dirty-files',
  'unknown-base',
  'git-status-error',
  'ssh-disconnected',
  'wsl-stopped'
])

/** Cheap pre-Git check: whether a summary could possibly be a dedicated bot worktree or carry bot holds. */
export function isPotentialBotSummary(args: {
  summary: RuntimeWorktreePsSummary
  store: RuntimeStore
  botHomeKeys: ReadonlySet<string>
  automationIndex: BotAutomationIndex
  orchestrationByWorktreeId: ReadonlyMap<string, BotOrchestrationWorktreeEvidence> | null
  orchestrationUnverified: boolean
  ownInstallationId?: string
}): boolean {
  const { summary, store, botHomeKeys, automationIndex, orchestrationByWorktreeId } = args
  if (
    args.orchestrationUnverified ||
    orchestrationByWorktreeId?.get(summary.worktreeId)?.botOwnedDispatch === true
  ) {
    return true
  }
  const meta = readLocalWorktreeMeta(store, summary.worktreeId)
  const ownInstallationId =
    args.ownInstallationId ?? knownHostInstallationId(getCanonicalUserDataPath())
  if (
    isLocalBotOwnerCreated(meta, ownInstallationId) ||
    (meta?.automationProvenance &&
      (automationIndex.status === 'unverified' ||
        automationIndex.automationsById.get(meta.automationProvenance.automationId)?.bot))
  ) {
    return true
  }
  return isWorktreeUnderBotHome(summary, store, botHomeKeys)
}

function isLosslessBotGitState(
  input: WorkspaceCleanupEvaluationInput,
  merge: WorkspaceCleanupMergeEvidence | undefined,
  onNamedBranch: boolean,
  agentOpen: boolean,
  now: number | undefined
): boolean {
  if (
    input.git.checkedAt === null ||
    input.git.clean !== true ||
    input.blockers.some((blocker) => LOSSY_GIT_BLOCKERS.has(blocker))
  ) {
    return false
  }
  // Removal preserves a named branch, but detached commits have no branch to hold them.
  if (!onNamedBranch && input.blockers.includes('unpushed-commits')) {
    return false
  }
  // No commits yet and an agent still open: it may be waiting for its user, so only idle days finish it.
  const mayAwaitUser =
    agentOpen &&
    merge?.closedReview === undefined &&
    // A companion's landing outranks this repo's own "unchanged", but the agent may still be waiting.
    (merge?.anchorUnchanged === true ||
      getWorkspaceCleanupMergeReasons(merge).includes('unchanged'))
  if (
    merge &&
    !mayAwaitUser &&
    (merge.aheadOfDefault === 0 ||
      isWorkspaceCleanupHeadLanded(merge) ||
      merge.closedReview !== undefined)
  ) {
    return true
  }
  return (
    now !== undefined &&
    input.lastActivityAt > 0 &&
    now - input.lastActivityAt >= BOT_WORKSPACE_SETTLED_MS
  )
}

/**
 * Evaluates bot holds and `botWorkspaces` qualification for one workspace.
 * Computes ALL fail-closed holds UNCONDITIONALLY before considering shared-folder membership
 * or qualification, so shared folders, corrupt storage, unfinished bot automations, retained
 * workers, open bot items, and cross-repo PRs ALWAYS block general cleanup too.
 */
export function evaluateBotWorkspaceEvidence(args: {
  summary: RuntimeWorktreePsSummary
  repo: Repo
  store: RuntimeStore
  input: WorkspaceCleanupEvaluationInput
  prCache: PRCacheView<PRInfo>
  botHomeKeys: ReadonlySet<string>
  automationIndex: BotAutomationIndex
  orchestrationSnapshot: BotOrchestrationSnapshot
  botItemsHolds: BotItemsCleanupHolds
  heldFileWorktreeIds: ReadonlySet<string>
  isSharedFolderMember: boolean
  /** An agent here has a saved resume; a reboot can leave it with no row. */
  hasSavedAgent?: boolean
  ownInstallationId?: string
  now?: number
  readPrVerifiedAt?: (
    repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
    branch: string,
    prNumber: number
  ) => number | undefined
}): BotWorkspaceEvaluationResult {
  const { summary, repo, store, input, prCache, automationIndex, botItemsHolds } = args
  const blockers: WorkspaceCleanupBlocker[] = []
  const meta = readLocalWorktreeMeta(store, summary.worktreeId)
  const orch =
    args.orchestrationSnapshot.status === 'ok'
      ? args.orchestrationSnapshot.byWorktreeId.get(summary.worktreeId)
      : undefined
  const underBotHome = isWorktreeUnderBotHome(summary, store, args.botHomeKeys)
  const handedOver = isHandedOverWorkspace(summary, store, meta)
  const ownInstallationId =
    args.ownInstallationId ?? knownHostInstallationId(getCanonicalUserDataPath())
  const hasAnyBotOwnerCreated = meta?.botOwner?.how === 'created'
  const hasLocalBotOwnerCreated = isLocalBotOwnerCreated(meta, ownInstallationId)

  if (
    args.orchestrationSnapshot.status === 'unverified' ||
    botItemsHolds.status === 'unverified' ||
    automationIndex.status === 'unverified'
  ) {
    blockers.push('bot-storage-unverified')
  }

  let finishedDedicatedBotAutomation = false
  const provenance = meta?.automationProvenance
  if (provenance) {
    if (provenance.origin === 'client') {
      if (underBotHome || hasAnyBotOwnerCreated) {
        blockers.push('bot-storage-unverified')
      }
    } else {
      const automation = automationIndex.automationsById.get(provenance.automationId)
      const isBotAutomation = Boolean(automation?.bot)
      const needsBotHold = isBotAutomation || underBotHome || hasAnyBotOwnerCreated
      const runRead = automationIndex.readRun(provenance.automationRunId)
      if (automationIndex.status === 'unverified' || runRead.status === 'unverified') {
        if (needsBotHold) {
          blockers.push('bot-storage-unverified')
        }
      } else {
        const run = runRead.run
        // Pruned (>100 final runs without a live terminal) or deleted-automation runs have no row;
        // live terminals, agents, and usage-limit checks still hold active work independently.
        const runFinished =
          run === undefined || (isFinalAutomationRunStatus(run.status) && !run.terminalPtyId)
        if (!runFinished && needsBotHold) {
          blockers.push('bot-work-active')
        }
        if (isBotAutomation && automation?.workspaceMode === 'new_per_run' && runFinished) {
          finishedDedicatedBotAutomation = true
        }
      }
    }
  }

  if (automationIndex.recurringTargetWorktreeIds.has(summary.worktreeId)) {
    blockers.push('bot-workspace-shared')
  }
  if (hasBotOrchestrationHold(orch)) {
    blockers.push('bot-work-active')
  }

  const worktreeView = toWorktreeReviewView(summary.branch, meta)
  const prItemRefs = collectWorktreePrItemRefs(worktreeView, repo, prCache)
  if (botItemsHolds.status === 'ok') {
    const holds = botItemHoldsForWorktree(botItemsHolds, summary.path)
    const heldByDispatch = orch?.dispatchIds.some((id) => holds.dispatches.has(id)) ?? false
    const heldByPr = prItemRefs.some((ref) => holds.prsLower.has(ref.toLowerCase()))
    const heldByAutomation =
      provenance !== undefined && holds.automations.has(provenance.automationId)
    if (heldByDispatch || heldByPr || heldByAutomation) {
      blockers.push('bot-work-active')
    }
    if (args.heldFileWorktreeIds.has(summary.worktreeId)) {
      blockers.push('bot-workspace-shared')
    }
  }

  const hasBotAssociation =
    underBotHome ||
    meta?.botOwner !== undefined ||
    orch !== undefined ||
    finishedDedicatedBotAutomation ||
    Boolean(provenance && automationIndex.automationsById.get(provenance.automationId)?.bot)
  if (
    hasBotAssociation &&
    hasOpenOrUnverifiedReviewHold({
      worktree: worktreeView,
      repo,
      prCache,
      now: args.now,
      readPrVerifiedAt: args.readPrVerifiedAt
    })
  ) {
    blockers.push('open-pr')
  }

  const createdByBotOwner =
    hasLocalBotOwnerCreated &&
    !orch?.hasRemoteCoordinatorDispatch &&
    !orch?.hasActiveOrRetainedWorker
  const createdByLocalBotWorker =
    orch !== undefined &&
    !orch.hasRemoteCoordinatorDispatch &&
    orch.createdWorkerStartedAt !== null &&
    summary.createdAt !== undefined &&
    summary.createdAt < orch.createdWorkerStartedAt + 1000 &&
    (underBotHome || orch.botOwnedDispatch) &&
    orch.settled
  const hasCrossStoreNonBotParent =
    summary.crossStoreParent !== undefined && !summary.crossStoreParent.parent.botOwned
  const hasDedicatedBotProvenance =
    !args.isSharedFolderMember &&
    !handedOver &&
    !hasCrossStoreNonBotParent &&
    !hasManualNonBotParent(summary, store, underBotHome) &&
    (createdByBotOwner || createdByLocalBotWorker || finishedDedicatedBotAutomation)

  return {
    blockers: [...new Set(blockers)],
    qualifiesForBotWorkspace:
      hasDedicatedBotProvenance &&
      isLosslessBotGitState(
        input,
        input.git.merge,
        summary.branch !== '',
        hasOpenAgent(summary.agents, args.hasSavedAgent === true, args.orchestrationSnapshot),
        args.now
      )
  }
}
