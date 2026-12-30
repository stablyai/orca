// Pass-level bot evidence preparation for workspace cleanup (orchestration, bot-items, and potential-bot gating).
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import {
  hasEnabledGeneralWorkspaceCleanupRule,
  hasEnabledWorkspaceCleanupRule,
  resolveWorkspaceCleanupPolicy,
  type ResolvedWorkspaceCleanupPolicy,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { splitWorktreeId } from '../../../shared/worktree/id'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { loadedBotGroupHomeFolderIds } from '../../bots/groups/bot-group-runtime-registry'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import {
  knownHostInstallationId,
  readExistingHostInstallationId
} from '../../runtime/hosts/platform-probe/host-descriptor'
import { readWorktreeBotItemsCleanupHolds } from './scan/workspace-cleanup-bot-item-holds'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  readBotOrchestrationSnapshotOffThread,
  type BotOrchestrationSnapshot
} from './scan/workspace-cleanup-bot-orchestration'
import {
  buildBotAutomationIndex,
  evaluateBotWorkspaceEvidence,
  isPotentialBotSummary,
  isWorktreeUnderBotHome,
  type BotAutomationIndex,
  type BotItemsCleanupHolds
} from './scan/workspace-cleanup-bot-holds'
import { readLocalWorktreeMeta } from './scan/workspace-cleanup-bot-ownership'
import { listFolderTaskMemberWorktreeIds } from './scan/workspace-cleanup-folder-task'
import { readWorkspaceCleanupPRVerifiedAt } from './scan/workspace-cleanup-pr-backfill'
import {
  buildHeldFileWorktreeIds,
  collectWorktreePrItemRefs,
  toWorktreeReviewView
} from './scan/workspace-cleanup-bot-review-holds'

export function resolveWorkspaceCleanupPolicyScope(args: {
  repos: ReadonlyMap<string, Repo>
  globalRules: WorkspaceCleanupRules
  scopedWorktreeId?: string
}): {
  policies: Map<string, ResolvedWorkspaceCleanupPolicy>
  anyRuleEnabled: boolean
  anyGeneralRuleEnabled: boolean
} {
  const policies = new Map<string, ResolvedWorkspaceCleanupPolicy>()
  for (const repo of args.repos.values()) {
    policies.set(
      repo.id,
      resolveWorkspaceCleanupPolicy({ workspaceCleanupPolicy: args.globalRules }, repo)
    )
  }
  const scopedRepoId = args.scopedWorktreeId
    ? splitWorktreeId(args.scopedWorktreeId)?.repoId
    : undefined
  const activePolicies = scopedRepoId
    ? [policies.get(scopedRepoId)].filter(Boolean)
    : [...policies.values()]
  return {
    policies,
    anyRuleEnabled: activePolicies.some(
      (policy) => policy && hasEnabledWorkspaceCleanupRule(policy.rules)
    ),
    anyGeneralRuleEnabled: activePolicies.some(
      (policy) => policy && hasEnabledGeneralWorkspaceCleanupRule(policy.rules)
    )
  }
}

export function applyBotWorkspaceEvidence(args: {
  summary: RuntimeWorktreePsSummary
  repo: Repo
  store: RuntimeStore
  runtime: OrcaRuntimeService
  now: number
  hostInput: WorkspaceCleanupEvaluationInput
  botCtx: BotCleanupPostGitContext
  isSharedFolderMember: boolean
  hasSavedAgent: boolean
}): WorkspaceCleanupEvaluationInput {
  const { summary, repo, store, runtime, now, hostInput, botCtx, isSharedFolderMember } = args
  const botEvidence = evaluateBotWorkspaceEvidence({
    summary,
    repo,
    store,
    input: hostInput,
    prCache: botCtx.prCache,
    botHomeKeys: botCtx.botHomeKeys,
    automationIndex: botCtx.automationIndex,
    orchestrationSnapshot: botCtx.orchestrationSnapshot,
    botItemsHolds: botCtx.botItemsHolds,
    heldFileWorktreeIds: botCtx.heldFileWorktreeIds,
    isSharedFolderMember,
    hasSavedAgent: args.hasSavedAgent,
    ownInstallationId: botCtx.ownInstallationId,
    now,
    readPrVerifiedAt: (targetRepo, branch, prNumber) =>
      readWorkspaceCleanupPRVerifiedAt({ store, runtime, repo: targetRepo, branch, prNumber })
  })
  const meta = readLocalWorktreeMeta(store, summary.worktreeId)
  const orch =
    botCtx.orchestrationSnapshot.status === 'ok'
      ? botCtx.orchestrationSnapshot.byWorktreeId.get(summary.worktreeId)
      : undefined
  const provenance = meta?.automationProvenance
  const items = botCtx.botItemsHolds
  const hasBotItemHold =
    items.status === 'ok' &&
    (botCtx.heldFileWorktreeIds.has(summary.worktreeId) ||
      (orch?.dispatchIds.some((id) => items.dispatches.has(id)) ?? false) ||
      (provenance !== undefined && items.automations.has(provenance.automationId)) ||
      collectWorktreePrItemRefs(
        toWorktreeReviewView(summary.branch, meta),
        repo,
        botCtx.prCache
      ).some((ref) => items.prsLower.has(ref.toLowerCase())))
  const recurringBotTargets = botCtx.automationIndex.recurringBotTargetWorktreeIds
  const hasHostBotState =
    botCtx.botHomeKeys.size > 0 ||
    items.status === 'unverified' ||
    (recurringBotTargets?.size ?? 0) > 0
  const botAssociated =
    botEvidence.qualifiesForBotWorkspace ||
    meta?.botOwner !== undefined ||
    isWorktreeUnderBotHome(summary, store, botCtx.botHomeKeys) ||
    orch?.botOwnedDispatch === true ||
    orch?.hasBotDispatch === true ||
    Boolean(
      provenance && botCtx.automationIndex.automationsById.get(provenance.automationId)?.bot
    ) ||
    (recurringBotTargets?.has(summary.worktreeId) ?? false) ||
    hasBotItemHold ||
    ((botCtx.orchestrationSnapshot.status === 'unverified' || items.status === 'unverified') &&
      hasHostBotState)
  return {
    ...hostInput,
    ...(botAssociated ? { botAssociated: true } : {}),
    reasons: botEvidence.qualifiesForBotWorkspace
      ? [...new Set([...hostInput.reasons, 'bot-workspace' as const])]
      : hostInput.reasons,
    blockers:
      botEvidence.blockers.length > 0
        ? [...new Set([...hostInput.blockers, ...botEvidence.blockers])]
        : hostInput.blockers
  }
}

export type BotCleanupPreGitContext = {
  botHomeKeys: ReadonlySet<string>
  automationIndex: BotAutomationIndex
  orchestrationSnapshot: BotOrchestrationSnapshot
  potentialBotIds: ReadonlySet<string>
  ownInstallationId?: string
}

export type BotCleanupPostGitContext = BotCleanupPreGitContext & {
  prCache: PRCacheView<PRInfo>
  botItemsHolds: BotItemsCleanupHolds
  heldFileWorktreeIds: ReadonlySet<string>
}

export async function collectBotCleanupPreGitContext(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  summaries: readonly RuntimeWorktreePsSummary[]
  anyRuleEnabled: boolean
  readAutomationIndex?: () => BotAutomationIndex
  signal?: AbortSignal
}): Promise<BotCleanupPreGitContext> {
  const { store, runtime, summaries, anyRuleEnabled } = args
  const readBots = () => [
    ...store.getBots(),
    ...loadedBotGroupHomeFolderIds(runtime).map((folderWorkspaceId) => ({ folderWorkspaceId }))
  ]
  const memberIdsBySummary = new Map<string, string[]>()
  const allWorktreeIds = new Set<string>()
  for (const summary of summaries) {
    allWorktreeIds.add(summary.worktreeId)
    const memberIds = listFolderTaskMemberWorktreeIds(
      readLocalWorktreeMeta(store, summary.worktreeId)?.taskFolderMembers
    )
    if (memberIds.length > 0) {
      memberIdsBySummary.set(summary.worktreeId, memberIds)
      for (const id of memberIds) {
        allWorktreeIds.add(id)
      }
    }
  }
  const rawOrchestrationSnapshot = anyRuleEnabled
    ? await readBotOrchestrationSnapshotOffThread({
        getOrchestrationDb: () => runtime.parts.orchestration.getExistingOrchestrationDb(),
        worktreeIds: [...allWorktreeIds],
        readBots,
        signal: args.signal
      })
    : { status: 'absent' as const }
  let orchestrationSnapshot: BotOrchestrationSnapshot = rawOrchestrationSnapshot
  if (rawOrchestrationSnapshot.status === 'ok' && memberIdsBySummary.size > 0) {
    const merged = new Map(rawOrchestrationSnapshot.byWorktreeId)
    for (const [summaryId, memberIds] of memberIdsBySummary) {
      for (const memberId of memberIds) {
        const memberEvidence = rawOrchestrationSnapshot.byWorktreeId.get(memberId)
        if (!memberEvidence) {
          continue
        }
        const existing = merged.get(summaryId)
        if (!existing) {
          merged.set(summaryId, memberEvidence)
          continue
        }
        const hasActiveOrRetainedWorker =
          existing.hasActiveOrRetainedWorker || memberEvidence.hasActiveOrRetainedWorker
        const createdWorkerStartedAt =
          existing.createdWorkerStartedAt === null
            ? memberEvidence.createdWorkerStartedAt
            : memberEvidence.createdWorkerStartedAt === null
              ? existing.createdWorkerStartedAt
              : Math.max(existing.createdWorkerStartedAt, memberEvidence.createdWorkerStartedAt)
        merged.set(summaryId, {
          ...existing,
          createdWorkerStartedAt,
          hasActiveOrRetainedWorker,
          settled: !hasActiveOrRetainedWorker && (existing.settled || memberEvidence.settled),
          hasBotDispatch: existing.hasBotDispatch || memberEvidence.hasBotDispatch,
          botOwnedDispatch: existing.botOwnedDispatch || memberEvidence.botOwnedDispatch,
          hasPendingQuestion: existing.hasPendingQuestion || memberEvidence.hasPendingQuestion,
          hasUnreadReport: existing.hasUnreadReport || memberEvidence.hasUnreadReport,
          hasRemoteCoordinatorDispatch:
            existing.hasRemoteCoordinatorDispatch || memberEvidence.hasRemoteCoordinatorDispatch,
          dispatchIds: [...new Set([...existing.dispatchIds, ...memberEvidence.dispatchIds])]
        })
      }
    }
    orchestrationSnapshot = { ...rawOrchestrationSnapshot, byWorktreeId: merged }
  }
  // Read after the await so a bot or automation created during the orchestration read is seen.
  const bots = readBots()
  const botHomeKeys = new Set<string>(bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  const automationIndex = args.readAutomationIndex
    ? args.readAutomationIndex()
    : buildBotAutomationIndex(store)
  const orchestrationByWorktreeId =
    orchestrationSnapshot.status === 'ok' ? orchestrationSnapshot.byWorktreeId : null
  const orchestrationUnverified = orchestrationSnapshot.status === 'unverified'
  const ownInstallationId =
    knownHostInstallationId(getCanonicalUserDataPath()) ??
    (await runtime.parts.host.readStoreInstallationId().catch(() => undefined)) ??
    (await readExistingHostInstallationId(getCanonicalUserDataPath()).catch(() => undefined))
  const potentialBotIds = new Set<string>()
  for (const summary of summaries) {
    if (
      isPotentialBotSummary({
        summary,
        store,
        botHomeKeys,
        automationIndex,
        orchestrationByWorktreeId,
        orchestrationUnverified,
        ownInstallationId
      })
    ) {
      potentialBotIds.add(summary.worktreeId)
    }
  }
  return { botHomeKeys, automationIndex, orchestrationSnapshot, potentialBotIds, ownInstallationId }
}

export async function collectBotCleanupPostGitContext(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  repos: ReadonlyMap<string, Repo>
  summaries: readonly RuntimeWorktreePsSummary[]
  anyGeneralRuleEnabled: boolean
  preGit: BotCleanupPreGitContext
}): Promise<BotCleanupPostGitContext> {
  const { store, runtime, repos, summaries, anyGeneralRuleEnabled, preGit } = args
  const prCache = store.getGitHubCache().pr
  const shouldReadBotItems = anyGeneralRuleEnabled || preGit.potentialBotIds.size > 0
  if (!shouldReadBotItems) {
    return {
      ...preGit,
      prCache,
      botItemsHolds: { status: 'absent' },
      heldFileWorktreeIds: new Set()
    }
  }
  const botItemsHolds = await readWorktreeBotItemsCleanupHolds({
    store,
    runtime,
    prCache,
    worktrees: summaries,
    repos,
    orchestrationSnapshot: preGit.orchestrationSnapshot
  })
  const heldFileWorktreeIds = new Set<string>()
  if (botItemsHolds.status === 'ok') {
    for (const summary of summaries) {
      const members = readLocalWorktreeMeta(store, summary.worktreeId)?.taskFolderMembers
      if (
        botItemsHolds.heldWorktreePaths.has(summary.path) ||
        members?.some((member) => botItemsHolds.heldWorktreePaths.has(member.checkoutPath))
      ) {
        heldFileWorktreeIds.add(summary.worktreeId)
      }
    }
    if (botItemsHolds.filePaths.length > 0) {
      for (const id of buildHeldFileWorktreeIds(summaries, botItemsHolds.filePaths)) {
        heldFileWorktreeIds.add(id)
      }
    }
  }
  return { ...preGit, prCache, botItemsHolds, heldFileWorktreeIds }
}
