import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  applyWorkspaceCleanupRepoOverride,
  buildFolderMembership,
  selectOwnedCleanupSummaries,
  summaryIdentity,
  type FolderMembershipIndex
} from './workspace-cleanup-folder-membership'
import {
  pairedFolderChildrenOnce,
  type PairedFolderChildren
} from './workspace-cleanup-paired-folder-children'
import { createWorkspaceCleanupListing } from './scan/workspace-cleanup-worktree-listing'
import { backfillWorkspaceCleanupPRCache } from './scan/workspace-cleanup-pr-backfill'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  hasEnabledGeneralWorkspaceCleanupRule,
  type ResolvedWorkspaceCleanupPolicy,
  type WorkspaceCleanupRepoOverride,
  type WorkspaceCleanupRules
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupEvaluationInput } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupWorkspaceRef } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { shortWorkspaceCleanupBranchName } from '../../../shared/workspace-cleanup/workspace-cleanup-candidate-fields'
import { scanCleanupTargets, unscannedCleanupInput } from './workspace-cleanup-target-scan'
import type { WorkspaceCleanupPaneAgentStates } from './workspace-cleanup-terminal-activity'
import {
  applyBotWorkspaceEvidence,
  collectBotCleanupPostGitContext,
  collectBotCleanupPreGitContext,
  resolveWorkspaceCleanupPolicyScope
} from './workspace-cleanup-bot-evidence-collection'
import {
  createPassBotAutomationIndex,
  type BotAutomationIndex
} from './scan/workspace-cleanup-bot-automation-index'
import type { WorkspaceCleanupGitEvidencePass } from './scan/workspace-cleanup-git-evidence-reuse'
import {
  cleanupInputWithoutGit,
  findBotCleanupPRBackfillIds,
  isOwnedCleanupSummary,
  listWorkspaceCleanupOwnedRepos,
  needsCleanupGitEvidence,
  withCleanupHostBlockers
} from './workspace-cleanup-host-evidence'
import { readCleanupSessions } from './workspace-cleanup-session-evidence'
import { workspaceCleanupPaneAgentStates } from './workspace-cleanup-terminal-activity'

export { listWorkspaceCleanupOwnedRepos } from './workspace-cleanup-host-evidence'

const WORKTREE_PS_LIMIT = 100_000

export type WorkspaceCleanupWorkspace = {
  ref: WorkspaceCleanupWorkspaceRef
  repo: Repo
  includeHiddenExternalWorktrees?: boolean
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

/** Every workspace this process owns, with the evidence the evaluator reads; one id narrows it for a
 * re-check, to that workspace and its folder siblings as listed now when `withFolderSiblings` is set. */
export async function collectWorkspaceCleanupWorkspaces(args: {
  store: RuntimeStore
  runtime: OrcaRuntimeService
  globalRules: WorkspaceCleanupRules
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
  readPairedFolderChildren?: () => Promise<PairedFolderChildren>
  /** Pass-scoped automation index reader reused across initial scan, backfill refresh, and rechecks. */
  readAutomationIndex?: () => BotAutomationIndex
  /** Scopes a preview pass to one repo with a hypothetical policy without mutating the store. */
  repoOverride?: WorkspaceCleanupRepoOverride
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
    const repos = applyWorkspaceCleanupRepoOverride(
      listWorkspaceCleanupOwnedRepos(store),
      repoOverride
    )
    if (!repos) {
      return []
    }
    // A targeted re-check projects only its worktree; a folder re-check projects once for the group.
    const needsFullListing = Boolean(args.withFolderSiblings || folderKey)
    const scopedWorktreeId = needsFullListing ? undefined : worktreeId
    const { policies, anyRuleEnabled, anyGeneralRuleEnabled } = resolveWorkspaceCleanupPolicyScope({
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
      args.readPairedFolderChildren ?? pairedFolderChildrenOnce(runtime)
    const loadSummaries = async () => {
      const ps = await runtime.parts.overview.getWorktreePs(
        WORKTREE_PS_LIMIT,
        true,
        false,
        scopedWorktreeId,
        {
          viewer: 'owner',
          includeHiddenExternalWorktrees: globalRules.includeHiddenExternalWorktrees === true
        }
      )
      if (ps.truncated) {
        throw new Error('Could not list every workspace on this host.')
      }
      const membership = buildFolderMembership(store, ps.worktrees, runtime)
      const owned = ps.worktrees.filter((summary) => isOwnedCleanupSummary(summary, repos))
      const selected = selectOwnedCleanupSummaries({
        owned,
        membership,
        ...args,
        repoOverrideId: repoOverride?.repoId
      })
      // The Git scan below decides how fresh its own listings are, so this filter forces no check.
      const listing = createWorkspaceCleanupListing(store, signal, () => 'reuse')
      const summaries = await listing.withoutCompanionCheckouts(selected)
      return { membership, summaries }
    }
    let { membership, summaries } = await loadSummaries()
    const scopedIds =
      repoOverride || args.onlyWorktreeIds
        ? summaries
            .filter((s) => hasEnabledGeneralWorkspaceCleanupRule(policies.get(s.repoId)!.rules))
            .map((s) => s.worktreeId)
        : []
    if (scopedIds.length > 0) {
      await backfillWorkspaceCleanupPRCache({ store, runtime, worktreeIds: scopedIds, signal })
      ;({ membership, summaries } = await loadSummaries())
    }
    const basePre = { store, runtime, anyRuleEnabled, readAutomationIndex, signal }
    let preGit = await collectBotCleanupPreGitContext({ ...basePre, summaries })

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
        preGit = await collectBotCleanupPreGitContext({ ...basePre, summaries })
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
    const { candidates, refused } = await scanCleanupTargets(
      store,
      runtime,
      gitTargets,
      signal,
      readAutomationIndex,
      args.gitEvidenceReuse,
      // A single removal checks its own lock. One locked sibling must veto the whole folder first.
      scopedWorktreeId !== undefined ? 'reuse' : isRecheck ? 'fresh' : 'verify'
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
    const botCtx = await collectBotCleanupPostGitContext({
      store,
      runtime,
      repos,
      summaries: freshSummaries,
      anyGeneralRuleEnabled,
      preGit
    })

    const sessionOf = readCleanupSessions(store, runtime, summaries.length)
    const scanned = new Set(gitTargets)
    const reviewAt = args.reviewNow ? args.reviewNow() : now
    return summaries.map((summary, index) => {
      const repo = repos.get(summary.repoId)!
      const candidate = candidates.get(summary.worktreeId)
      const freshSummary = freshSummaries[index]!
      // A target Git no longer lists carries no evidence, so it can only be kept.
      const baseInput: WorkspaceCleanupEvaluationInput = candidate
        ? candidate
        : scanned.has(summary.worktreeId)
          ? unscannedCleanupInput(summary, refused)
          : cleanupInputWithoutGit(summary)
      const session = sessionOf(summary.worktreeId)
      const hostInput = withCleanupHostBlockers(baseInput, summary, session)
      const folderSiblings = membership.siblingsOf(summary)
      const localFolderKey = membership.localFolderKeyOf(summary)
      const input = applyBotWorkspaceEvidence({
        summary: freshSummary,
        repo,
        store,
        runtime,
        now: reviewAt,
        hostInput,
        botCtx,
        isSharedFolderMember: localFolderKey !== null || folderSiblings.length > 0,
        hasSavedAgent: session.savedAgentTurnAt !== undefined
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
        includeHiddenExternalWorktrees: globalRules.includeHiddenExternalWorktrees === true,
        policy: policies.get(summary.repoId)!,
        input,
        paneAgentStates: workspaceCleanupPaneAgentStates(summary),
        removing: summary.removing === true,
        identity: summaryIdentity(summary),
        folderSiblings,
        localFolderKey,
        findPairedHeldFolders: membership.findPairedHeldFolders,
        readPairedFolderChildren
      }
    })
  } finally {
    localAutomationIndex?.dispose()
  }
}
