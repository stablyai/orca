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
import { readWorktreeBotItemsCleanupHolds } from './workspace-cleanup-bot-item-holds'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  readBotOrchestrationSnapshotOffThread,
  type BotOrchestrationSnapshot
} from './workspace-cleanup-bot-orchestration'
import {
  buildBotAutomationIndex,
  evaluateBotWorkspaceEvidence,
  isPotentialBotSummary,
  type BotAutomationIndex,
  type BotItemsCleanupHolds
} from './workspace-cleanup-bot-holds'
import { readWorkspaceCleanupPRVerifiedAt } from '../../ipc/workspace-cleanup/workspace-cleanup-pr-backfill'
import { buildHeldFileWorktreeIds } from './workspace-cleanup-bot-review-holds'
import {
  DEFAULT_ORCA_YAML_READ_TIMEOUT_MS,
  loadHooksDetailedAsync
} from '../../workspace-hooks/hooks'
import {
  UNREADABLE_ORCA_YAML_CLEANUP,
  type WorkspaceCleanupYamlSource
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'

export async function readRepoYamlCleanupsAsync(
  repos: Iterable<Repo>,
  options?: { signal?: AbortSignal }
): Promise<Map<string, WorkspaceCleanupYamlSource>> {
  const entries = await Promise.all(
    [...repos].map(async (repo): Promise<readonly [string, WorkspaceCleanupYamlSource]> => {
      const result = await loadHooksDetailedAsync(repo.path, {
        signal: options?.signal,
        timeoutMs: DEFAULT_ORCA_YAML_READ_TIMEOUT_MS
      })
      if (result.status === 'error') {
        return [repo.id, UNREADABLE_ORCA_YAML_CLEANUP]
      }
      return [repo.id, result.status === 'ok' ? result.hooks?.cleanup : undefined]
    })
  )
  return new Map(entries)
}

export async function resolveWorkspaceCleanupPolicyScope(args: {
  repos: ReadonlyMap<string, Repo>
  globalRules: WorkspaceCleanupRules
  scopedWorktreeId?: string
  signal?: AbortSignal
}): Promise<{
  policies: Map<string, ResolvedWorkspaceCleanupPolicy>
  anyRuleEnabled: boolean
  anyGeneralRuleEnabled: boolean
}> {
  const yamlCleanups = await readRepoYamlCleanupsAsync(args.repos.values(), {
    signal: args.signal
  })
  const policies = new Map<string, ResolvedWorkspaceCleanupPolicy>()
  for (const repo of args.repos.values()) {
    policies.set(
      repo.id,
      resolveWorkspaceCleanupPolicy(
        { workspaceCleanupPolicy: args.globalRules },
        repo,
        yamlCleanups.get(repo.id)
      )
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
  runtime: OrcaRuntimeService
  now: number
  hostInput: WorkspaceCleanupEvaluationInput
  botCtx: BotCleanupPostGitContext
  isSharedFolderMember: boolean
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
    now,
    readPrVerifiedAt: (targetRepo, branch, prNumber) =>
      readWorkspaceCleanupPRVerifiedAt({ store, runtime, repo: targetRepo, branch, prNumber })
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

export async function collectBotCleanupPreGitContext(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  summaries: readonly RuntimeWorktreePsSummary[]
  anyRuleEnabled: boolean
  readAutomationIndex?: () => BotAutomationIndex
}): Promise<BotCleanupPreGitContext> {
  const { store, runtime, summaries, anyRuleEnabled } = args
  const readBots = () => store.getBots?.() ?? []
  const orchestrationSnapshot = anyRuleEnabled
    ? await readBotOrchestrationSnapshotOffThread({
        getOrchestrationDb: () => runtime.getExistingOrchestrationDb(),
        worktreeIds: summaries.map((summary) => summary.worktreeId),
        readBots
      })
    : { status: 'absent' as const }
  // Read after the await so a bot or automation created during the orchestration read is seen.
  const bots = readBots()
  const botHomeKeys = new Set<string>(bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  const automationIndex = args.readAutomationIndex
    ? args.readAutomationIndex()
    : buildBotAutomationIndex(store)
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
      if (botItemsHolds.heldWorktreePaths.has(summary.path)) {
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
