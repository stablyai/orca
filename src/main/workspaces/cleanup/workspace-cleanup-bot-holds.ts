// Fail-closed bot workspace provenance, safety holds, and lossless qualification.
import { isFinalAutomationRunStatus } from '../../../shared/automations/history/automation-run'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupMergeEvidence
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import {
  hasBotOrchestrationHold,
  type BotOrchestrationSnapshot,
  type BotOrchestrationWorktreeEvidence
} from './workspace-cleanup-bot-orchestration'
import {
  collectWorktreePrItemRefs,
  hasOpenOrUnverifiedReviewHold,
  toWorktreeReviewView
} from './workspace-cleanup-bot-review-holds'
import type { BotAutomationIndex } from './workspace-cleanup-bot-automation-index'

export {
  buildBotAutomationIndex,
  createPassBotAutomationIndex,
  type BotAutomationIndex,
  type PassBotAutomationIndex
} from './workspace-cleanup-bot-automation-index'
export {
  buildHeldFileWorktreeIds,
  collectWorktreePrItemRefs,
  hasOpenOrUnverifiedReviewHold,
  normalizePathForContainment,
  parseGitHubPrUrl
} from './workspace-cleanup-bot-review-holds'

export type BotItemsCleanupHolds =
  | { status: 'absent' }
  | { status: 'unverified' }
  | {
      status: 'ok'
      dispatches: ReadonlySet<string>
      prsLower: ReadonlySet<string>
      automations: ReadonlySet<string>
      heldWorktreePaths: ReadonlySet<string>
      filePaths: readonly string[]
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
  'ssh-disconnected'
])

function readLocalWorktreeMeta(store: RuntimeStore, worktreeId: string) {
  return store.peekWorktreeMetaForHost
    ? store.peekWorktreeMetaForHost(worktreeId, LOCAL_EXECUTION_HOST_ID)
    : store.getWorktreeMeta(worktreeId)
}

/** Cheap pre-Git check: whether a summary could possibly be a dedicated bot worktree or carry bot holds. */
export function isPotentialBotSummary(args: {
  summary: RuntimeWorktreePsSummary
  store: RuntimeStore
  botHomeKeys: ReadonlySet<string>
  automationIndex: BotAutomationIndex
  orchestrationByWorktreeId: ReadonlyMap<string, BotOrchestrationWorktreeEvidence> | null
  orchestrationUnverified: boolean
}): boolean {
  const { summary, store, botHomeKeys, automationIndex, orchestrationByWorktreeId } = args
  if (
    args.orchestrationUnverified ||
    orchestrationByWorktreeId?.get(summary.worktreeId)?.botOwnedDispatch === true
  ) {
    return true
  }
  const meta = readLocalWorktreeMeta(store, summary.worktreeId)
  if (
    meta?.botOwner?.how === 'created' ||
    (meta?.automationProvenance &&
      automationIndex.automationsById.get(meta.automationProvenance.automationId)?.bot)
  ) {
    return true
  }
  return isWorktreeUnderBotHome(summary, store, botHomeKeys)
}

/** True when the worktree's lineage chain sits under a bot home (not a plain human worktree). */
export function isWorktreeUnderBotHome(
  summary: Pick<
    RuntimeWorktreePsSummary,
    'worktreeId' | 'parentWorktreeId' | 'workspaceLineage' | 'crossStoreParent'
  >,
  store: RuntimeStore,
  botHomeKeys: ReadonlySet<string>
): boolean {
  if (summary.crossStoreParent?.parent.botOwned) {
    return true
  }
  if (botHomeKeys.size === 0) {
    return false
  }
  const folderEdges = store.getAllWorkspaceLineage?.() ?? {}
  const parentEdges = store.getAllWorktreeLineage?.() ?? {}
  const seen = new Set<string>()
  let currentId: string | null = summary.worktreeId
  for (let depth = 0; currentId !== null && !seen.has(currentId) && depth < 32; depth++) {
    seen.add(currentId)
    const folderKey =
      currentId === summary.worktreeId
        ? (summary.workspaceLineage?.parentWorkspaceKey ??
          folderEdges[worktreeWorkspaceKey(currentId)]?.parentWorkspaceKey)
        : folderEdges[worktreeWorkspaceKey(currentId)]?.parentWorkspaceKey
    if (folderKey && botHomeKeys.has(folderKey)) {
      return true
    }
    const edge = parentEdges[currentId]
    currentId =
      currentId === summary.worktreeId
        ? (summary.parentWorktreeId ?? edge?.parentWorktreeId ?? null)
        : (edge?.parentWorktreeId ?? null)
  }
  return false
}

/** True when a worktree was explicitly handed over from human work rather than created by a bot. */
export function isHandedOverWorkspace(
  summary: Pick<RuntimeWorktreePsSummary, 'worktreeId' | 'crossStoreParent'>,
  store: RuntimeStore,
  meta = readLocalWorktreeMeta(store, summary.worktreeId)
): boolean {
  if (
    meta?.botOwner?.how === 'handed-over' ||
    summary.crossStoreParent?.capture.source === 'bot-hand-over'
  ) {
    return true
  }
  const edge = store.getAllWorkspaceLineage?.()[worktreeWorkspaceKey(summary.worktreeId)]
  return edge?.capture.source === 'bot-hand-over'
}

function isLosslessBotGitState(
  input: WorkspaceCleanupEvaluationInput,
  merge: WorkspaceCleanupMergeEvidence | undefined,
  onNamedBranch: boolean,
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
  if (
    merge &&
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
  now?: number
  readPrVerifiedAt?: (
    repo: Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>,
    branch: string,
    prNumber: number
  ) => number | undefined
}): BotWorkspaceEvaluationResult {
  const {
    summary,
    repo,
    store,
    input,
    prCache,
    botHomeKeys,
    automationIndex,
    orchestrationSnapshot,
    botItemsHolds,
    heldFileWorktreeIds,
    isSharedFolderMember
  } = args

  const blockers: WorkspaceCleanupBlocker[] = []
  const meta = readLocalWorktreeMeta(store, summary.worktreeId)
  const orch =
    orchestrationSnapshot.status === 'ok'
      ? orchestrationSnapshot.byWorktreeId.get(summary.worktreeId)
      : undefined
  const underBotHome = isWorktreeUnderBotHome(summary, store, botHomeKeys)
  const handedOver = isHandedOverWorkspace(summary, store, meta)
  const hasBotOwnerCreated = meta?.botOwner?.how === 'created'

  if (orchestrationSnapshot.status === 'unverified' || botItemsHolds.status === 'unverified') {
    blockers.push('bot-storage-unverified')
  }

  let finishedDedicatedBotAutomation = false
  const provenance = meta?.automationProvenance
  if (provenance) {
    if (provenance.origin === 'client') {
      if (underBotHome || hasBotOwnerCreated) {
        blockers.push('bot-storage-unverified')
      }
    } else {
      const automation = automationIndex.automationsById.get(provenance.automationId)
      const run = automationIndex.getRun(provenance.automationRunId)
      const isBotAutomation = Boolean(automation?.bot)
      const runFinished =
        run !== undefined && isFinalAutomationRunStatus(run.status) && !run.terminalPtyId
      if (!runFinished && (isBotAutomation || underBotHome || hasBotOwnerCreated)) {
        blockers.push('bot-work-active')
      }
      if (isBotAutomation && automation?.workspaceMode === 'new_per_run' && runFinished) {
        finishedDedicatedBotAutomation = true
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
    const heldByDispatch = orch?.dispatchIds.some((id) => botItemsHolds.dispatches.has(id)) ?? false
    const heldByPr = prItemRefs.some((ref) => botItemsHolds.prsLower.has(ref.toLowerCase()))
    const heldByAutomation =
      provenance !== undefined && botItemsHolds.automations.has(provenance.automationId)
    if (heldByDispatch || heldByPr || heldByAutomation) {
      blockers.push('bot-work-active')
    }
    if (heldFileWorktreeIds.has(summary.worktreeId)) {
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

  const createdByBotOwner = hasBotOwnerCreated && !orch?.hasActiveOrRetainedWorker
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
    !isSharedFolderMember &&
    !handedOver &&
    !hasCrossStoreNonBotParent &&
    (createdByBotOwner || createdByLocalBotWorker || finishedDedicatedBotAutomation)

  return {
    blockers: [...new Set(blockers)],
    qualifiesForBotWorkspace:
      hasDedicatedBotProvenance &&
      isLosslessBotGitState(input, input.git.merge, summary.branch !== '', args.now)
  }
}
