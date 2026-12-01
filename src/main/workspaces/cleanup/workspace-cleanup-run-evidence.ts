import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import {
  buildFolderMembership,
  folderGroupByKey,
  folderGroupOf,
  summaryHostId,
  summaryIdentity,
  type FolderMembershipIndex
} from './workspace-cleanup-folder-membership'
import {
  pairedFolderChildrenOnce,
  type PairedFolderChildren
} from './workspace-cleanup-paired-folder-children'
import { listClientUnsavedEditorWorktreeIds } from './workspace-cleanup-client-unsaved-editors'
import { runtimeVisibleRepos } from '../../runtime/workspaces/catalog/runtime-visible-catalog'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import { backfillWorkspaceCleanupPRCache } from '../../ipc/workspace-cleanup/workspace-cleanup-pr-backfill'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  getPersistedWorkspaceCleanupActivityAt,
  WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupCandidate
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import type {
  ResolvedWorkspaceCleanupPolicy,
  WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupWorkspaceRef } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { shortWorkspaceCleanupBranchName } from '../../../shared/workspace-cleanup/workspace-cleanup-candidate-fields'
import type { WorkspaceCleanupPaneAgentStates } from './workspace-cleanup-terminal-activity'
import {
  applyBotWorkspaceEvidence,
  collectBotCleanupPostGitContext,
  collectBotCleanupPreGitContext,
  findBotBackfillTargetIds,
  resolveWorkspaceCleanupPolicyScope
} from './workspace-cleanup-bot-evidence-collection'

const DAY_MS = 24 * 60 * 60 * 1000
const WORKTREE_PS_LIMIT = 100_000
const LIVE_AGENT_STATES = new Set(['working', 'blocked', 'waiting'])

export type WorkspaceCleanupWorkspace = {
  ref: WorkspaceCleanupWorkspaceRef
  repo: Repo
  policy: ResolvedWorkspaceCleanupPolicy
  input: WorkspaceCleanupEvaluationInput
  paneAgentStates: WorkspaceCleanupPaneAgentStates
  removing: boolean
  /** Its host identity; every workspace here is this host's. */
  identity: string
  /** The host identities of the worktrees its folder workspace lists, on any host. */
  folderSiblings: readonly string[]
  /** Local folder key (`folder:<id>`) when this workspace belongs to a folder on this host. */
  localFolderKey: string | null
  findPairedHeldFolders: FolderMembershipIndex['findPairedHeldFolders']
  readPairedFolderChildren: () => Promise<PairedFolderChildren>
}

/** Repos whose checkouts this process owns; a host served by its own orcad is that server's to clean. */
export function listWorkspaceCleanupOwnedRepos(store: RuntimeStore): Map<string, Repo> {
  const repos = new Map<string, Repo>()
  for (const repo of runtimeVisibleRepos(store)) {
    if (isRepoOnCatalogHost(repo) && !isFolderRepo(repo)) {
      repos.set(repo.id, repo)
    }
  }
  return repos
}

function isOwnedSummary(summary: RuntimeWorktreePsSummary, repos: Map<string, Repo>): boolean {
  return (
    repos.has(summary.repoId) &&
    summaryHostId(summary) === LOCAL_EXECUTION_HOST_ID &&
    summary.workspaceKind !== 'folder-workspace'
  )
}

function summaryActivityAt(summary: RuntimeWorktreePsSummary): number {
  return getPersistedWorkspaceCleanupActivityAt({
    lastActivityAt: summary.lastActivityAt ?? 0,
    createdAt: summary.createdAt
  })
}

/** Git evidence costs a status and merge proof per checkout; skip it where no enabled rule can fire. */
function needsGitEvidence(
  summary: RuntimeWorktreePsSummary,
  rules: WorkspaceCleanupRules,
  now: number,
  potentialBot: boolean
): boolean {
  if (summary.isMainWorktree || summary.isPinned) {
    return false
  }
  // These reasons come only from the scan's Git and run/worker evidence.
  if (
    rules.merged.enabled ||
    rules.unchanged.enabled ||
    rules.automationRuns.enabled ||
    rules.orchestrationWorkers.enabled ||
    (rules.botWorkspaces.enabled && potentialBot)
  ) {
    return true
  }
  // Filesystem activity can only make a workspace newer, so the persisted stamp bounds the inactive rule.
  return (
    rules.inactive.enabled && now - summaryActivityAt(summary) >= rules.inactive.afterDays * DAY_MS
  )
}

function inputWithoutGit(summary: RuntimeWorktreePsSummary): WorkspaceCleanupEvaluationInput {
  const blockers: WorkspaceCleanupBlocker[] = []
  if (summary.isMainWorktree) {
    blockers.push('main-worktree')
  }
  if (summary.isPinned) {
    blockers.push('pinned')
  }
  return {
    reasons: [],
    blockers,
    lastActivityAt: summaryActivityAt(summary),
    git: { clean: null, upstreamAhead: null, upstreamBehind: null, checkedAt: null }
  }
}

/** Every connected window, this host's own included, reports its unsaved buffers; the session adds drafts no window holds open. Keyed by identity so path spellings match. */
function dirtyEditorWorktreeIds(store: RuntimeStore, runtime: OrcaRuntimeService): Set<string> {
  const session = store.getWorkspaceSession?.(LOCAL_EXECUTION_HOST_ID)
  const ids = new Set([...listClientUnsavedEditorWorktreeIds(runtime)].map(worktreeIdentityKey))
  for (const [worktreeId, files] of Object.entries(session?.openFilesByWorktree ?? {})) {
    if (files.some((file) => file.dirtyDraftContent !== undefined)) {
      ids.add(worktreeIdentityKey(worktreeId))
    }
  }
  return ids
}

async function scanTargets(
  store: RuntimeStore,
  runtime: OrcaRuntimeService,
  worktreeIds: string[],
  signal: AbortSignal | undefined
): Promise<Map<string, WorkspaceCleanupCandidate>> {
  const candidates = new Map<string, WorkspaceCleanupCandidate>()
  for (let start = 0; start < worktreeIds.length; start += WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT) {
    const batch = worktreeIds.slice(start, start + WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT)
    // Re-stat activity: a time rule must not fire on a stale persisted stamp.
    const result = await scanWorkspaceCleanup(
      store,
      { worktreeIds: batch, refreshActivity: true },
      // Without the orchestration store the scan can't prove a worker was released.
      { signal, getOrchestrationDb: () => runtime.getExistingOrchestrationDb() }
    )
    for (const candidate of result.candidates) {
      // A same-id repo row on another host scans too; only this host's checkout is evidence here.
      if (normalizeExecutionHostId(candidate.executionHostId) === LOCAL_EXECUTION_HOST_ID) {
        candidates.set(candidate.worktreeId, candidate)
      }
    }
  }
  return candidates
}

function withHostBlockers(
  input: WorkspaceCleanupEvaluationInput,
  summary: RuntimeWorktreePsSummary,
  agentLive: boolean,
  dirtyEditor: boolean
): WorkspaceCleanupEvaluationInput {
  const blockers = [...input.blockers]
  if (agentLive) {
    blockers.push('live-agent')
  }
  // The workspace a window or phone has open; removing it would pull it out from under the user.
  if (summary.isActive) {
    blockers.push('active-workspace')
  }
  // Old hosts omit the count; current ones send zero, so absence is unknown liveness.
  if (summary.unverifiableTerminalCount !== 0) {
    blockers.push('terminal-liveness-unknown')
  }
  if (dirtyEditor) {
    blockers.push('dirty-editor-buffer')
  }
  return { ...input, blockers }
}

/** Every workspace this process owns, with the evidence the evaluator reads; one id narrows it for a
 * re-check, to that workspace and its folder siblings as listed now when `withFolderSiblings` is set. */
export async function collectWorkspaceCleanupWorkspaces(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  globalRules: WorkspaceCleanupRules
  now: number
  worktreeId?: string
  withFolderSiblings?: boolean
  /** Narrows a full listing to every owned member of one local folder for a group recheck. */
  folderKey?: string
  /** The scan's read of paired servers, or a fresh reader for pre-removal rechecks. */
  readPairedFolderChildren?: () => Promise<PairedFolderChildren>
  signal?: AbortSignal
}): Promise<WorkspaceCleanupWorkspace[]> {
  const { store, runtime, globalRules, now, worktreeId, folderKey, signal } = args
  const repos = listWorkspaceCleanupOwnedRepos(store)
  // A targeted re-check projects only its worktree; a folder re-check projects once for the group.
  const needsFullListing = Boolean(args.withFolderSiblings || folderKey)
  const scopedWorktreeId = needsFullListing ? undefined : worktreeId
  const { policies, anyRuleEnabled, anyGeneralRuleEnabled } = resolveWorkspaceCleanupPolicyScope({
    repos,
    globalRules,
    scopedWorktreeId
  })
  // When general rules are on, backfill before getWorktreePs so active/live blockers reflect post-backfill state.
  if (anyGeneralRuleEnabled) {
    await backfillWorkspaceCleanupPRCache({ store, runtime, worktreeId: scopedWorktreeId, signal })
  }
  const readPairedFolderChildren =
    args.readPairedFolderChildren ?? pairedFolderChildrenOnce(runtime)
  const loadSummaries = async () => {
    const ps = await runtime.getWorktreePs(WORKTREE_PS_LIMIT, true, false, scopedWorktreeId)
    if (ps.truncated) {
      throw new Error('Could not list every workspace on this host.')
    }
    const membership = buildFolderMembership(store, ps.worktrees)
    const owned = ps.worktrees.filter((summary) => isOwnedSummary(summary, repos))
    const summaries =
      folderKey !== undefined
        ? folderGroupByKey(owned, folderKey, membership.localFolderKeyOf)
        : args.withFolderSiblings && worktreeId !== undefined
          ? folderGroupOf(owned, worktreeId, membership.siblingsOf)
          : owned
    return { membership, summaries }
  }
  let { membership, summaries } = await loadSummaries()
  let preGit = collectBotCleanupPreGitContext({ store, runtime, summaries, anyRuleEnabled })

  // Bot-only fast path: backfill PR cache ONLY for candidate bot worktrees, leaving human-only hosts untouched.
  if (!anyGeneralRuleEnabled && anyRuleEnabled && preGit.potentialBotIds.size > 0) {
    const backfillIds = findBotBackfillTargetIds({
      summaries,
      policies,
      potentialBotIds: preGit.potentialBotIds
    })
    if (backfillIds.length > 0) {
      await backfillWorkspaceCleanupPRCache({ store, runtime, worktreeIds: backfillIds, signal })
      ;({ membership, summaries } = await loadSummaries())
      // Refresh orchestration & automation snapshot so work started during PR backfill is never missed.
      preGit = collectBotCleanupPreGitContext({ store, runtime, summaries, anyRuleEnabled })
    }
  }

  const gitTargets = summaries
    .filter((summary) =>
      needsGitEvidence(
        summary,
        policies.get(summary.repoId)!.rules,
        now,
        preGit.potentialBotIds.has(summary.worktreeId)
      )
    )
    .map((summary) => summary.worktreeId)
  const candidates = await scanTargets(store, runtime, gitTargets, signal)
  const botCtx = await collectBotCleanupPostGitContext({
    store,
    runtime,
    repos,
    summaries,
    anyGeneralRuleEnabled,
    preGit
  })

  const dirtyEditors = dirtyEditorWorktreeIds(store, runtime)
  const scanned = new Set(gitTargets)
  return summaries.map((summary) => {
    const repo = repos.get(summary.repoId)!
    const candidate = candidates.get(summary.worktreeId)
    const agentLive = summary.agents.some((agent) => LIVE_AGENT_STATES.has(agent.state))
    const paneAgentStates = new Map(summary.agents.map((agent) => [agent.paneKey, agent.state]))
    // A target Git no longer lists carries no evidence, so it can only be kept.
    const baseInput: WorkspaceCleanupEvaluationInput = candidate
      ? candidate
      : scanned.has(summary.worktreeId)
        ? { ...inputWithoutGit(summary), blockers: ['git-status-error'] }
        : inputWithoutGit(summary)
    const hostInput = withHostBlockers(
      baseInput,
      summary,
      agentLive,
      dirtyEditors.has(worktreeIdentityKey(summary.worktreeId))
    )
    const folderSiblings = membership.siblingsOf(summary)
    const localFolderKey = membership.localFolderKeyOf(summary)
    const input = applyBotWorkspaceEvidence({
      summary,
      repo,
      store,
      hostInput,
      botCtx,
      isSharedFolderMember: localFolderKey !== null || folderSiblings.length > 0
    })
    return {
      ref: {
        worktreeId: summary.worktreeId,
        ...(candidate?.executionHostId ? { executionHostId: candidate.executionHostId } : {}),
        repoId: repo.id,
        repoName: repo.displayName,
        displayName: summary.displayName,
        branch: shortWorkspaceCleanupBranchName(summary.branch),
        path: summary.path
      },
      repo,
      policy: policies.get(summary.repoId)!,
      input,
      paneAgentStates,
      removing: summary.removing === true,
      identity: summaryIdentity(summary),
      folderSiblings,
      localFolderKey,
      findPairedHeldFolders: membership.findPairedHeldFolders,
      readPairedFolderChildren
    }
  })
}
