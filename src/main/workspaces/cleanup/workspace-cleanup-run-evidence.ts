import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import * as folderMembership from './workspace-cleanup-folder-membership'
import * as folderChildren from './workspace-cleanup-paired-folder-children'
import { scanWorkspaceCleanup } from '../../ipc/workspace-cleanup/workspace-cleanup-scan'
import { backfillWorkspaceCleanupPRCache } from '../../ipc/workspace-cleanup/workspace-cleanup-pr-backfill'
import type { Repo } from '../../../shared/repository/repo-types'
import * as executionHost from '../../../shared/execution-host/execution-host'
import * as cleanup from '../../../shared/workspace-cleanup/workspace-cleanup'
import * as policyTypes from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  evaluateWorkspaceCleanup,
  type WorkspaceCleanupEvaluationInput
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { readWorkspaceCleanupLocalFileActivity } from './workspace-cleanup-local-file-activity'
import type { WorkspaceCleanupWorkspaceRef } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { shortWorkspaceCleanupBranchName } from '../../../shared/workspace-cleanup/workspace-cleanup-candidate-fields'
import type { WorkspaceCleanupPaneAgentStates } from './workspace-cleanup-terminal-activity'
import * as evidenceCollection from './workspace-cleanup-bot-evidence-collection'
import {
  createPassBotAutomationIndex,
  type BotAutomationIndex
} from './workspace-cleanup-bot-automation-index'
import type { WorkspaceCleanupGitEvidencePass } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-reuse'
import {
  cleanupInputWithoutGit,
  dirtyEditorWorktreeIds,
  findBotCleanupPRBackfillIds,
  isOwnedCleanupSummary,
  listWorkspaceCleanupOwnedRepos,
  needsCleanupGitEvidence,
  withCleanupHostBlockers
} from './workspace-cleanup-host-evidence'
import { workspaceCleanupPaneAgentStates } from './workspace-cleanup-terminal-activity'

export { listWorkspaceCleanupOwnedRepos } from './workspace-cleanup-host-evidence'

const WORKTREE_PS_LIMIT = 100_000

export type WorkspaceCleanupWorkspace = {
  ref: WorkspaceCleanupWorkspaceRef
  repo: Repo
  policy: policyTypes.ResolvedWorkspaceCleanupPolicy
  input: WorkspaceCleanupEvaluationInput
  paneAgentStates: WorkspaceCleanupPaneAgentStates
  removing: boolean
  /** Its host identity; every workspace here is this host's. */
  identity: string
  /** The host identities of the worktrees its folder workspace lists, on any host. */
  folderSiblings: readonly string[]
  /** Local folder key (`folder:<id>`) when this workspace belongs to a folder on this host. */
  localFolderKey: string | null
  findPairedHeldFolders: folderMembership.FolderMembershipIndex['findPairedHeldFolders']
  readPairedFolderChildren: () => Promise<folderChildren.PairedFolderChildren>
}

async function scanTargets(
  store: RuntimeStore,
  runtime: OrcaRuntimeService,
  worktreeIds: string[],
  signal: AbortSignal | undefined,
  readAutomationIndex: () => BotAutomationIndex,
  gitEvidenceReuse: WorkspaceCleanupGitEvidencePass | undefined
): Promise<Map<string, cleanup.WorkspaceCleanupCandidate>> {
  const candidates = new Map<string, cleanup.WorkspaceCleanupCandidate>()
  const limit = cleanup.WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT
  for (let start = 0; start < worktreeIds.length; start += limit) {
    const batch = worktreeIds.slice(start, start + limit)
    // Re-stat activity: a time rule must not fire on a stale persisted stamp.
    const result = await scanWorkspaceCleanup(
      store,
      { worktreeIds: batch, refreshActivity: true },
      // Without the orchestration store the scan can't prove a worker was released.
      {
        signal,
        getOrchestrationDb: () => runtime.getExistingOrchestrationDb(),
        findAutomationRun: (runId) => {
          const runRead = readAutomationIndex().readRun(runId)
          return runRead.status === 'ok' ? runRead.run : undefined
        },
        gitEvidenceReuse
      }
    )
    for (const candidate of result.candidates) {
      // A same-id repo row on another host scans too; only this host's checkout is evidence here.
      const host = executionHost.normalizeExecutionHostId(candidate.executionHostId)
      if (host === executionHost.LOCAL_EXECUTION_HOST_ID) {
        candidates.set(candidate.worktreeId, candidate)
      }
    }
  }
  return candidates
}

/** Every workspace this process owns, with the evidence the evaluator reads; one id narrows it for a
 * re-check, to that workspace and its folder siblings as listed now when `withFolderSiblings` is set. */
export async function collectWorkspaceCleanupWorkspaces(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  globalRules: policyTypes.WorkspaceCleanupRules
  now: number
  /** Wall-clock reader evaluated after Git/bot-item reads so closed-review TTL checks use decision time. */
  reviewNow?: () => number
  worktreeId?: string
  withFolderSiblings?: boolean
  /** Narrows a full listing to every owned member of one local folder for a group recheck. */
  folderKey?: string
  /** Narrows a scoped pass to selected worktrees plus their local folder siblings. */
  onlyWorktreeIds?: ReadonlySet<string>
  /** The scan's read of paired servers, or a fresh reader for pre-removal rechecks. */
  readPairedFolderChildren?: () => Promise<folderChildren.PairedFolderChildren>
  /** Pass-scoped automation index reader reused across initial scan, backfill refresh, and rechecks. */
  readAutomationIndex?: () => BotAutomationIndex
  /** Scopes a preview pass to one repo with a hypothetical policy without mutating the store. */
  repoOverride?: policyTypes.WorkspaceCleanupRepoOverride
  /** Background runner pass only; removal rechecks never pass it, so they always read fresh. */
  gitEvidenceReuse?: WorkspaceCleanupGitEvidencePass
  signal?: AbortSignal
}): Promise<WorkspaceCleanupWorkspace[]> {
  const { store, runtime, globalRules, now, worktreeId, folderKey, repoOverride, signal } = args
  const localAutomationIndex = args.readAutomationIndex
    ? null
    : createPassBotAutomationIndex(store, runtime)
  const readAutomationIndex = args.readAutomationIndex ?? localAutomationIndex!.read
  try {
    const repos = folderMembership.applyWorkspaceCleanupRepoOverride(
      listWorkspaceCleanupOwnedRepos(store),
      repoOverride
    )
    if (!repos) {
      return []
    }
    // A targeted re-check projects only its worktree; a folder re-check projects once for the group.
    const needsFullListing = Boolean(args.withFolderSiblings || folderKey)
    const scopedWorktreeId = needsFullListing ? undefined : worktreeId
    const { policies, anyRuleEnabled, anyGeneralRuleEnabled } =
      evidenceCollection.resolveWorkspaceCleanupPolicyScope({
        repos,
        globalRules,
        scopedWorktreeId
      })
    // When general rules are on, backfill before getWorktreePs so active/live blockers reflect post-backfill state.
    if (anyGeneralRuleEnabled && !repoOverride && !args.onlyWorktreeIds) {
      await backfillWorkspaceCleanupPRCache({
        store,
        runtime,
        worktreeId: scopedWorktreeId,
        signal
      })
    }
    const readPairedFolderChildren =
      args.readPairedFolderChildren ?? folderChildren.pairedFolderChildrenOnce(runtime)
    const loadSummaries = async () => {
      const ps = await runtime.getWorktreePs(WORKTREE_PS_LIMIT, true, false, scopedWorktreeId)
      if (ps.truncated) {
        throw new Error('Could not list every workspace on this host.')
      }
      const membership = folderMembership.buildFolderMembership(store, ps.worktrees, runtime)
      const owned = ps.worktrees.filter((summary) => isOwnedCleanupSummary(summary, repos))
      const summaries = folderMembership.selectOwnedCleanupSummaries({
        owned,
        membership,
        ...args,
        repoOverrideId: repoOverride?.repoId
      })
      return { membership, summaries }
    }
    let { membership, summaries } = await loadSummaries()
    const scopedIds =
      repoOverride || args.onlyWorktreeIds
        ? summaries
            .filter((s) =>
              policyTypes.hasEnabledGeneralWorkspaceCleanupRule(policies.get(s.repoId)!.rules)
            )
            .map((s) => s.worktreeId)
        : []
    if (scopedIds.length > 0) {
      await backfillWorkspaceCleanupPRCache({ store, runtime, worktreeIds: scopedIds, signal })
      ;({ membership, summaries } = await loadSummaries())
    }
    const basePre = { store, runtime, anyRuleEnabled, readAutomationIndex, signal }
    let preGit = await evidenceCollection.collectBotCleanupPreGitContext({ ...basePre, summaries })

    // Backfill PR cache for candidate bot worktrees and any bot-associated stale unlinked closed PRs.
    const backfillIds = await findBotCleanupPRBackfillIds({
      summaries,
      repos,
      policies,
      store,
      runtime,
      preGit,
      anyRuleEnabled,
      anyGeneralRuleEnabled,
      hasRepoOverride: repoOverride !== undefined || args.onlyWorktreeIds !== undefined,
      alreadyBackfilledIds: scopedIds,
      now: args.reviewNow ? args.reviewNow() : now,
      signal
    })
    const isRecheck = worktreeId !== undefined || folderKey !== undefined
    if (backfillIds.length > 0) {
      await backfillWorkspaceCleanupPRCache({
        store,
        runtime,
        worktreeIds: backfillIds,
        includeClosedUnlinked: true,
        signal
      })
      // Full passes reuse the first inventory (removals always run a fresh pre-removal recheck); rechecks refresh after backfill.
      if (isRecheck) {
        ;({ membership, summaries } = await loadSummaries())
        preGit = await evidenceCollection.collectBotCleanupPreGitContext({ ...basePre, summaries })
      }
    }

    const gitTargets = summaries
      .filter((summary) =>
        needsCleanupGitEvidence(
          summary,
          policies.get(summary.repoId)!.rules,
          now,
          preGit.potentialBotIds.has(summary.worktreeId)
        )
      )
      .map((summary) => summary.worktreeId)
    const candidates = await scanTargets(
      store,
      runtime,
      gitTargets,
      signal,
      readAutomationIndex,
      args.gitEvidenceReuse
    )
    // Fresh scan reads Git directly, so catch branch switches or HEAD detachments inside getWorktreePs's short cache window.
    const freshSummaries = summaries.map((summary) => {
      const candidate = candidates.get(summary.worktreeId)
      if (!candidate) {
        return summary
      }
      const liveBranch = candidate.branch === 'HEAD' ? '' : `refs/heads/${candidate.branch}`
      return liveBranch !== summary.branch ? { ...summary, branch: liveBranch } : summary
    })
    const botCtx = await evidenceCollection.collectBotCleanupPostGitContext({
      store,
      runtime,
      repos,
      summaries: freshSummaries,
      anyGeneralRuleEnabled,
      preGit
    })

    const dirtyEditors = dirtyEditorWorktreeIds(store, runtime)
    const scanned = new Set(gitTargets)
    const reviewAt = args.reviewNow ? args.reviewNow() : now
    const workspaces = summaries.map((summary, index) => {
      const repo = repos.get(summary.repoId)!
      const candidate = candidates.get(summary.worktreeId)
      const freshSummary = freshSummaries[index]!
      // A target Git no longer lists carries no evidence, so it can only be kept.
      const baseInput: WorkspaceCleanupEvaluationInput = candidate
        ? candidate
        : scanned.has(summary.worktreeId)
          ? { ...cleanupInputWithoutGit(summary), blockers: ['git-status-error'] }
          : cleanupInputWithoutGit(summary)
      const hostInput = withCleanupHostBlockers(
        baseInput,
        summary,
        dirtyEditors.has(worktreeIdentityKey(summary.worktreeId))
      )
      const folderSiblings = membership.siblingsOf(summary)
      const localFolderKey = membership.localFolderKeyOf(summary)
      const input = evidenceCollection.applyBotWorkspaceEvidence({
        summary: freshSummary,
        repo,
        store,
        runtime,
        now: reviewAt,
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
          branch: shortWorkspaceCleanupBranchName(freshSummary.branch),
          path: summary.path
        },
        repo,
        policy: policies.get(summary.repoId)!,
        input,
        paneAgentStates: workspaceCleanupPaneAgentStates(summary),
        removing: summary.removing === true,
        identity: folderMembership.summaryIdentity(summary),
        folderSiblings,
        localFolderKey,
        findPairedHeldFolders: membership.findPairedHeldFolders,
        readPairedFolderChildren
      }
    })
    return await mapWithConcurrency(workspaces, 2, async (workspace) => {
      const evaluation = evaluateWorkspaceCleanup(workspace.input, workspace.policy, reviewAt)
      if (evaluation.action !== 'keep' || evaluation.cause !== 'local-activity-unknown') {
        return workspace
      }
      const activity = await readWorkspaceCleanupLocalFileActivity(
        workspace.ref.path,
        workspace.input.git.atRiskLocalFiles,
        signal,
        workspace.policy.rules.keepWhen
      )
      return {
        ...workspace,
        input: {
          ...workspace.input,
          lastActivityAt: Math.max(workspace.input.lastActivityAt, activity ?? 0),
          git: { ...workspace.input.git, localChangesLastActivityAt: activity }
        }
      }
    })
  } finally {
    localAutomationIndex?.dispose()
  }
}
