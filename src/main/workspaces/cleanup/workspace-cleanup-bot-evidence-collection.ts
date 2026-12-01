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
import type { BotItemsRemote } from '../../bots/bot-items-ops'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  readBotOrchestrationSnapshot,
  type BotOrchestrationSnapshot
} from './workspace-cleanup-bot-orchestration'
import {
  buildBotAutomationIndex,
  evaluateBotWorkspaceEvidence,
  isPotentialBotSummary,
  type BotAutomationIndex,
  type BotItemsCleanupHolds
} from './workspace-cleanup-bot-holds'
import {
  buildHeldFileWorktreeIds,
  collectWorktreePrItemRefs
} from './workspace-cleanup-bot-review-holds'

/** Queries bot-items active holds strictly from `active_item_links`; fails closed on error or missing table. */
export async function readBotItemsCleanupHolds(args: {
  existingStore: (() => Promise<Pick<BotItemsRemote, 'activeCleanupHolds'> | null>) | undefined
  dispatches: readonly string[]
  prs: readonly string[]
  automations: readonly string[]
  includeFiles: boolean
}): Promise<BotItemsCleanupHolds> {
  if (!args.existingStore) {
    return { status: 'absent' }
  }
  let store: Pick<BotItemsRemote, 'activeCleanupHolds'> | null
  try {
    store = await args.existingStore()
  } catch (error) {
    console.warn('[workspace-cleanup] Bot items store unreadable; holding candidates', error)
    return { status: 'unverified' }
  }
  if (!store) {
    return { status: 'absent' }
  }
  if (
    args.dispatches.length === 0 &&
    args.prs.length === 0 &&
    args.automations.length === 0 &&
    !args.includeFiles
  ) {
    return {
      status: 'ok',
      dispatches: new Set(),
      prsLower: new Set(),
      automations: new Set(),
      filePaths: []
    }
  }
  try {
    const result = await store.activeCleanupHolds({
      dispatches: args.dispatches,
      prs: args.prs,
      automations: args.automations,
      includeFiles: args.includeFiles
    })
    if (!result.verified) {
      return { status: 'unverified' }
    }
    return {
      status: 'ok',
      dispatches: new Set(result.dispatches),
      prsLower: new Set(result.prs.map((pr) => pr.toLowerCase())),
      automations: new Set(result.automations),
      filePaths: result.files
    }
  } catch (error) {
    console.warn('[workspace-cleanup] Bot items hold query failed; holding candidates', error)
    return { status: 'unverified' }
  }
}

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

export function findBotBackfillTargetIds(args: {
  summaries: readonly RuntimeWorktreePsSummary[]
  policies: ReadonlyMap<string, ResolvedWorkspaceCleanupPolicy>
  potentialBotIds: ReadonlySet<string>
}): string[] {
  return args.summaries
    .filter(
      (summary) =>
        !summary.isMainWorktree &&
        !summary.isPinned &&
        args.potentialBotIds.has(summary.worktreeId) &&
        args.policies.get(summary.repoId)?.rules.botWorkspaces.enabled
    )
    .map((summary) => summary.worktreeId)
}

export function applyBotWorkspaceEvidence(args: {
  summary: RuntimeWorktreePsSummary
  repo: Repo
  store: RuntimeStore
  hostInput: WorkspaceCleanupEvaluationInput
  botCtx: BotCleanupPostGitContext
  isSharedFolderMember: boolean
}): WorkspaceCleanupEvaluationInput {
  const { summary, repo, store, hostInput, botCtx, isSharedFolderMember } = args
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
    isSharedFolderMember
  })
  return {
    ...hostInput,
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
}

export type BotCleanupPostGitContext = BotCleanupPreGitContext & {
  prCache: PRCacheView<PRInfo>
  botItemsHolds: BotItemsCleanupHolds
  heldFileWorktreeIds: ReadonlySet<string>
}

export function collectBotCleanupPreGitContext(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  summaries: readonly RuntimeWorktreePsSummary[]
  anyRuleEnabled: boolean
  readAutomationIndex?: () => BotAutomationIndex
}): BotCleanupPreGitContext {
  const { store, runtime, summaries, anyRuleEnabled } = args
  const bots = store.getBots?.() ?? []
  const botHomeKeys = new Set<string>(bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  const automationIndex = args.readAutomationIndex
    ? args.readAutomationIndex()
    : buildBotAutomationIndex(store)
  const orchestrationSnapshot = anyRuleEnabled
    ? readBotOrchestrationSnapshot({
        getOrchestrationDb: () => runtime.getExistingOrchestrationDb(),
        worktreeIds: summaries.map((summary) => summary.worktreeId),
        bots
      })
    : { status: 'absent' as const }
  const orchestrationByWorktreeId =
    orchestrationSnapshot.status === 'ok' ? orchestrationSnapshot.byWorktreeId : null
  const orchestrationUnverified = orchestrationSnapshot.status === 'unverified'
  const potentialBotIds = new Set<string>()
  for (const summary of summaries) {
    if (
      isPotentialBotSummary({
        summary,
        store,
        botHomeKeys,
        automationIndex,
        orchestrationByWorktreeId,
        orchestrationUnverified
      })
    ) {
      potentialBotIds.add(summary.worktreeId)
    }
  }
  return { botHomeKeys, automationIndex, orchestrationSnapshot, potentialBotIds }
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
  const orchestrationByWorktreeId =
    preGit.orchestrationSnapshot.status === 'ok' ? preGit.orchestrationSnapshot.byWorktreeId : null
  const dispatches = new Set<string>()
  const prs = new Set<string>()
  const automations = new Set<string>()
  for (const summary of summaries) {
    const repo = repos.get(summary.repoId)!
    for (const id of orchestrationByWorktreeId?.get(summary.worktreeId)?.dispatchIds ?? []) {
      dispatches.add(id)
    }
    const meta = store.getWorktreeMeta(summary.worktreeId)
    if (meta?.automationProvenance) {
      automations.add(meta.automationProvenance.automationId)
    }
    for (const prRef of collectWorktreePrItemRefs(
      {
        branch: summary.branch,
        linkedPR: meta?.linkedPR ?? null,
        suppressedGitHubPR: meta?.suppressedGitHubPR,
        linkedItems: meta?.linkedItems,
        linkedWorkItem: meta?.linkedWorkItem,
        linkedTaskSourceContext: meta?.linkedTaskSourceContext,
        linkedGitLabMR: meta?.linkedGitLabMR,
        linkedBitbucketPR: meta?.linkedBitbucketPR,
        linkedAzureDevOpsPR: meta?.linkedAzureDevOpsPR,
        linkedGiteaPR: meta?.linkedGiteaPR
      },
      repo,
      prCache
    )) {
      prs.add(prRef)
    }
  }
  const botItemsHost = runtime.botItems
  const botItemsHolds = await readBotItemsCleanupHolds({
    existingStore: botItemsHost ? () => botItemsHost.existingStore(false) : undefined,
    dispatches: [...dispatches],
    prs: [...prs],
    automations: [...automations],
    includeFiles: summaries.length > 0
  })
  const heldFileWorktreeIds =
    botItemsHolds.status === 'ok'
      ? buildHeldFileWorktreeIds(summaries, botItemsHolds.filePaths)
      : new Set<string>()
  return { ...preGit, prCache, botItemsHolds, heldFileWorktreeIds }
}
