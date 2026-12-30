import type { WorkspaceCleanupBlocker } from '#shared/workspace-cleanup/workspace-cleanup'
import type {
  WorkspaceCleanupEvaluation,
  WorkspaceCleanupEvaluationInput,
  WorkspaceCleanupKeepCause
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { hasWorktreeAtRiskLocalFiles } from '../../../shared/worktree/removal/at-risk-local-files'
import {
  WORKSPACE_CLEANUP_REPORT_ROW_LIMIT,
  WORKSPACE_CLEANUP_ROW_IGNORED_FILE_LIMIT,
  type WorkspaceCleanupRowDetails,
  WORKSPACE_CLEANUP_UNWATCHED_CAUSES,
  type WorkspaceCleanupRun,
  type WorkspaceCleanupRunOutcome,
  type WorkspaceCleanupRunRow
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'

export type WorkspaceCleanupKeptOutcome = Pick<
  WorkspaceCleanupRunRow,
  'outcome' | 'reason' | 'keepCause' | 'waiting'
>

const KEEP_CAUSE_REPO_BLOCKERS: Partial<
  Record<WorkspaceCleanupKeepCause, readonly WorkspaceCleanupBlocker[]>
> = {
  'locked-by-git': ['locked-by-git'],
  'open-pr': ['open-pr'],
  'uncommitted-changes': ['dirty-files'],
  'unpushed-commits': ['unpushed-commits'],
  'ignored-files': ['ignored-files'],
  'wsl-stopped': ['wsl-stopped'],
  'git-unknown': ['unknown-base', 'git-status-error', 'wsl-stopped', 'ssh-disconnected']
}

function blockingReposForCause(
  input: Pick<WorkspaceCleanupEvaluationInput, 'git'>,
  cause: WorkspaceCleanupKeepCause,
  anchorRepoName?: string
): string[] | undefined {
  const formatName = (folder: string): string =>
    folder === '.' && anchorRepoName ? anchorRepoName : folder
  if (cause === 'unmerged-changes') {
    const unmerged = input.git.unmergedRepos
    return unmerged?.length ? unmerged.map(formatName) : undefined
  }
  const matchedBlockers = KEEP_CAUSE_REPO_BLOCKERS[cause]
  if (!matchedBlockers) {
    return undefined
  }
  const repos = new Set<string>()
  const blockersByRepo = input.git.blockersByRepo
  if (blockersByRepo) {
    for (const [folder, blockers] of Object.entries(blockersByRepo)) {
      if (blockers.some((blocker) => matchedBlockers.includes(blocker))) {
        repos.add(formatName(folder))
      }
    }
  }
  if (cause === 'git-unknown' && input.git.unreadableActivityRepos?.length) {
    for (const folder of input.git.unreadableActivityRepos) {
      repos.add(formatName(folder))
    }
  }
  return repos.size > 0 ? [...repos] : undefined
}

/** What the evidence already says about a row, for its label; no new Git reads. */
export function workspaceCleanupRowDetails(
  input: Pick<WorkspaceCleanupEvaluationInput, 'git'>,
  evaluation?: WorkspaceCleanupEvaluation,
  anchorRepoName?: string
): WorkspaceCleanupRowDetails {
  const review = input.git.merge?.mergedReview
  const files = input.git.atRiskLocalFiles
  const extraRoot = input.git.extraRootFiles
  const blockingRepos =
    evaluation?.action === 'keep'
      ? blockingReposForCause(input, evaluation.cause, anchorRepoName)
      : undefined
  return {
    ...(review?.containsHead ? { prNumber: review.number } : {}),
    ...(files && hasWorktreeAtRiskLocalFiles(files)
      ? {
          ignoredFiles: {
            count: files.count,
            samplePaths: files.samplePaths.slice(0, WORKSPACE_CLEANUP_ROW_IGNORED_FILE_LIMIT),
            complete: files.complete
          }
        }
      : {}),
    ...(blockingRepos ? { blockingRepos } : {}),
    ...(extraRoot && extraRoot.count > 0
      ? {
          extraRootFiles: {
            count: extraRoot.count,
            samplePaths: extraRoot.samplePaths.slice(0, WORKSPACE_CLEANUP_ROW_IGNORED_FILE_LIMIT),
            complete: extraRoot.complete
          }
        }
      : {})
  }
}

export function keptRunOutcome(
  evaluation: WorkspaceCleanupEvaluation
): WorkspaceCleanupKeptOutcome {
  if (evaluation.action !== 'keep') {
    // Archive needs the archive backend; until then the runner only deletes.
    return { outcome: 'kept', reason: evaluation.reason, keepCause: 'archive-unavailable' }
  }
  return {
    outcome: 'kept',
    keepCause: evaluation.cause,
    ...(evaluation.reason ? { reason: evaluation.reason } : {}),
    ...(evaluation.waiting ? { waiting: evaluation.waiting } : {})
  }
}

const NOTABLE_KEPT_CAUSES: ReadonlySet<WorkspaceCleanupKeepCause> = new Set([
  'bot-work-active',
  'bot-workspace-shared',
  'bot-storage-unverified',
  'archive-script',
  'open-pr'
])

/** True when a kept row explains why cleanup left a matched or bot-held workspace behind. */
export function isNotableWorkspaceCleanupKeptRow(row: WorkspaceCleanupRunRow): boolean {
  return (
    row.outcome === 'kept' &&
    (row.reason !== undefined ||
      row.keptOnRecheck === true ||
      (row.keepCause !== undefined && NOTABLE_KEPT_CAUSES.has(row.keepCause)))
  )
}

// Acted-on rows first, then notable holds, then other protections (e.g. pinned), waiting, and non-matches.
function rowRank(row: WorkspaceCleanupRunRow): number {
  if (row.outcome !== 'kept') {
    return 0
  }
  if (isNotableWorkspaceCleanupKeptRow(row)) {
    return 1
  }
  if (row.keepCause === 'no-rule-matched') {
    return 4
  }
  return row.keepCause === 'waiting' ? 3 : 2
}

export function summarizeWorkspaceCleanupRun(args: {
  id: string
  trigger: WorkspaceCleanupRun['trigger']
  startedAt: number
  finishedAt: number
  rows: WorkspaceCleanupRunRow[]
  chatHistory?: WorkspaceCleanupRun['chatHistory']
  error?: string
}): WorkspaceCleanupRun {
  const rows = args.rows.filter(
    (row) => row.keepCause === undefined || !WORKSPACE_CLEANUP_UNWATCHED_CAUSES.has(row.keepCause)
  )
  const counts: Record<WorkspaceCleanupRunOutcome, number> = {
    removed: 0,
    archived: 0,
    kept: 0,
    failed: 0
  }
  let freedBytes = 0
  for (const row of rows) {
    counts[row.outcome] += 1
    if ((row.outcome === 'removed' || row.outcome === 'archived') && row.sizeBytes) {
      freedBytes += row.sizeBytes
    }
  }
  return {
    id: args.id,
    trigger: args.trigger,
    startedAt: args.startedAt,
    finishedAt: args.finishedAt,
    counts,
    freedBytes,
    rows: rows
      .map((row, index) => ({ row, index }))
      .sort(
        (a, b) =>
          rowRank(a.row) - rowRank(b.row) ||
          a.row.worktreeId.localeCompare(b.row.worktreeId) ||
          a.index - b.index
      )
      .slice(0, WORKSPACE_CLEANUP_REPORT_ROW_LIMIT)
      .map(({ row }) => row),
    ...(args.chatHistory ? { chatHistory: args.chatHistory } : {}),
    ...(args.error ? { error: args.error } : {})
  }
}
