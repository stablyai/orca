import {
  getWorkspaceCleanupMergeReasons,
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupMergeEvidence
} from '#shared/workspace-cleanup/workspace-cleanup'
import type { WorktreeAtRiskLocalFiles } from '#shared/worktree/removal/at-risk-local-files'
import type { WorkspaceCleanupGitEvidence } from './workspace-cleanup-git-evidence'

const UNCHECKED_LOCAL_FILES: WorktreeAtRiskLocalFiles = {
  count: 0,
  samplePaths: [],
  complete: false
}

/** Keeps the row's own branch and missing-checkout state; everything else is the more careful of both. */
export function combineCompanionEvidence(
  row: WorkspaceCleanupGitEvidence,
  companion: WorkspaceCleanupGitEvidence,
  folder: string
): WorkspaceCleanupGitEvidence {
  const cleans = [row.clean, companion.clean]
  return {
    ...row,
    merge: moreCarefulMerge(row.merge, companion.merge),
    clean: cleans.includes(false) ? false : cleans.includes(null) ? null : true,
    upstreamAhead: sumKnown(unpushedCount(row), unpushedCount(companion)),
    upstreamBehind: sumKnown(row.upstreamBehind, companion.upstreamBehind),
    checkedAt:
      row.checkedAt === null || companion.checkedAt === null
        ? null
        : Math.min(row.checkedAt, companion.checkedAt),
    dirtyFileCount: sumKnown(row.dirtyFileCount, companion.dirtyFileCount),
    headOnRemote: isPublished(row) && isPublished(companion),
    atRiskLocalFiles: combineLocalFiles(row.atRiskLocalFiles, companion.atRiskLocalFiles, folder),
    stoppedWslDistro: row.stoppedWslDistro ?? companion.stoppedWslDistro,
    blockers: [...row.blockers, ...companion.blockers]
  }
}

/** Lists member folders still unmerged when at least one repo in the workspace has merged changes. */
export function collectUnmergedRepos(
  entries: readonly { folder: string; evidence: WorkspaceCleanupGitEvidence }[]
): string[] | undefined {
  const hasMerged = entries.some(({ evidence }) =>
    getWorkspaceCleanupMergeReasons(evidence.merge).includes('merged')
  )
  if (!hasMerged) {
    return undefined
  }
  const unmerged = entries
    .filter(({ evidence }) => getWorkspaceCleanupMergeReasons(evidence.merge).length === 0)
    .map(({ folder }) => folder)
  return unmerged.length > 0 ? unmerged : undefined
}

/** Combines every Git checkout in a folder-project task workspace as one unit (no anchor checkout). */
export function combineFolderMembersEvidence(
  entries: readonly { folder: string; evidence: WorkspaceCleanupGitEvidence }[]
): WorkspaceCleanupGitEvidence {
  const [first, ...rest] = entries
  const seeded: WorkspaceCleanupGitEvidence = {
    ...first.evidence,
    atRiskLocalFiles: prefixLocalFiles(first.evidence.atRiskLocalFiles, first.folder),
    upstreamAhead: unpushedCount(first.evidence),
    headOnRemote: isPublished(first.evidence)
  }
  const combined = rest.reduce(
    (acc, { folder, evidence }) => combineCompanionEvidence(acc, evidence, folder),
    seeded
  )
  const hasDetachedUnpushed = entries.some(
    ({ evidence }) => evidence.branch === '' && evidence.blockers.includes('unpushed-commits')
  )
  const firstNamedBranch =
    entries.find(({ evidence }) => Boolean(evidence.branch))?.evidence.branch ?? ''
  const unmergedRepos = collectUnmergedRepos(entries)
  return {
    ...combined,
    branch: hasDetachedUnpushed ? '' : firstNamedBranch,
    missingCheckout: undefined,
    blockersByRepo: Object.fromEntries(
      entries.map(({ folder, evidence }) => [folder, [...new Set(evidence.blockers)]])
    ),
    ...(unmergedRepos ? { unmergedRepos } : {})
  }
}

function sumKnown(a: number | null | undefined, b: number | null | undefined): number | null {
  return typeof a === 'number' && typeof b === 'number' ? a + b : null
}

/** Null when commits are at risk but Git could not count them against an upstream. */
function unpushedCount({ blockers, upstreamAhead }: WorkspaceCleanupGitEvidence): number | null {
  return blockers.includes('unpushed-commits') ? upstreamAhead || null : 0
}

function isPublished({ merge, headOnRemote }: WorkspaceCleanupGitEvidence): boolean {
  return isWorkspaceCleanupHeadLanded(merge) || headOnRemote === true
}

function moreCarefulMerge(
  row: WorkspaceCleanupMergeEvidence | undefined,
  companion: WorkspaceCleanupMergeEvidence | undefined
): WorkspaceCleanupMergeEvidence | undefined {
  if (!row || !companion) {
    return undefined
  }
  if (landingRank(companion) >= landingRank(row)) {
    return row
  }
  return {
    headInDefaultBranch:
      companion.headInDefaultBranch || companion.mergedReview?.containsHead === true,
    aheadOfDefault: companion.aheadOfDefault,
    headInCoordinatorBranch: companion.headInCoordinatorBranch,
    companionMerged: getWorkspaceCleanupMergeReasons(companion).includes('merged'),
    anchorUnchanged:
      row.anchorUnchanged || getWorkspaceCleanupMergeReasons(row).includes('unchanged')
  }
}

/** Unlanded, only in the coordinator's branch, merged, unchanged: a workspace claims no more than its lowest repo. */
function landingRank(merge: WorkspaceCleanupMergeEvidence): number {
  const reasons = getWorkspaceCleanupMergeReasons(merge)
  if (reasons.length === 0) {
    return isWorkspaceCleanupHeadLanded(merge) ? 1 : 0
  }
  return reasons.includes('merged') ? 2 : 3
}

function prefixLocalFiles(
  files: WorktreeAtRiskLocalFiles | null,
  folder: string
): WorktreeAtRiskLocalFiles {
  const own = files ?? UNCHECKED_LOCAL_FILES
  return {
    count: own.count,
    samplePaths: own.samplePaths.map((file) => `${folder}/${file}`),
    complete: own.complete,
    ...(own.trackedEdits ? { trackedEdits: true } : {})
  }
}

function combineLocalFiles(
  row: WorktreeAtRiskLocalFiles | null,
  companion: WorktreeAtRiskLocalFiles | null,
  folder: string
): WorktreeAtRiskLocalFiles {
  const own = row ?? UNCHECKED_LOCAL_FILES
  const other = companion ?? UNCHECKED_LOCAL_FILES
  return {
    count: own.count + other.count,
    samplePaths: [...own.samplePaths, ...other.samplePaths.map((file) => `${folder}/${file}`)],
    complete: own.complete && other.complete,
    ...(own.trackedEdits || other.trackedEdits ? { trackedEdits: true } : {})
  }
}
