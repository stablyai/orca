import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { TaskFolderMemberCheckout } from '../../../shared/project/task-folder/task-folder-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  getWorkspaceCleanupMergeReasons,
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupMergeEvidence
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorktreeAtRiskLocalFiles } from '../../../shared/worktree/removal/at-risk-local-files'
import type { GitWorktreeInfo, Worktree } from '../../../shared/worktree/types'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { qualifyRefWithRemote } from '../../runtime/workspaces/task-folder/task-folder-git'
import { mergeWorktree } from '../worktrees/metadata/worktree-metadata-merge'
import {
  resolvePersistedWorkspaceCleanupActivityWorktree,
  resolveWorkspaceCleanupActivityWithTimeout,
  type WorkspaceCleanupFsActivityCache
} from './workspace-cleanup-activity'
import { listCompanionCheckouts } from './workspace-cleanup-companion-checkouts'
import { companionEvidenceId } from './workspace-cleanup-evidence-entry'
import {
  readWorkspaceCleanupGitEvidence,
  type WorkspaceCleanupGitEvidence
} from './workspace-cleanup-git-evidence'
import type {
  WorkspaceCleanupGitEvidencePass,
  WorkspaceCleanupRepoEvidenceReuse
} from './workspace-cleanup-git-evidence-reuse'
import { isWorkspaceCleanupLockedByGit } from './workspace-cleanup-git-lock'
import type { WorkspaceCleanupGitRoute } from './workspace-cleanup-git-route'
import {
  createWorkspaceCleanupRepoRefs,
  hasOpenCachedGitHubPR,
  type WorkspaceCleanupRepoRefs
} from './workspace-cleanup-merge-evidence'
import {
  REPO_SCAN_CONCURRENCY,
  throwIfWorkspaceCleanupScanAborted,
  WorkspaceCleanupScanCancelledError,
  WORKTREE_SCAN_CONCURRENCY
} from './workspace-cleanup-scan-primitives'
import type { WorkspaceCleanupListing } from './workspace-cleanup-worktree-listing'

/** One repo's lookups, shared by every row of a scan that reads the repo. */
type RepoReads = {
  repoRefs: WorkspaceCleanupRepoRefs
  /** Background runner only: reuses a kept row's unchanged evidence. */
  reuse?: WorkspaceCleanupRepoEvidenceReuse
  readActivity: (route: WorkspaceCleanupGitRoute, worktree: Worktree) => Promise<Worktree>
}

/** Another repo's checkout in a multi-repo workspace, as that repo lists it now. */
export type CleanupCompanion = {
  member: TaskFolderMemberCheckout
  repo: Repo
  listed?: GitWorktreeInfo
  /** Null when the repo could not be listed. */
  lockedByGit: boolean | null
}

export type CleanupRepoReads = {
  forRepo: (repo: Repo) => RepoReads
  /** Read timeouts include the wait for Git, so companions must not add to the checkouts read at once. */
  inCheckoutSlot: <T>(read: () => Promise<T>) => Promise<T>
  companionsOf: (workspace: Worktree) => Promise<CleanupCompanion[]>
  baseRefOf: (member: TaskFolderMemberCheckout, workspace: Worktree) => string | undefined
}

export function createCleanupRepoReads(
  store: Pick<RuntimeStore, 'getRepoForHost' | 'getProjects'>,
  listing: Pick<WorkspaceCleanupListing, 'listRepo' | 'checkoutsByPath'>,
  prCache: PRCacheView<PRInfo>,
  evidencePass?: WorkspaceCleanupGitEvidencePass,
  signal?: AbortSignal
): CleanupRepoReads {
  const readsByRepoId = new Map<string, RepoReads>()
  const forRepo = (repo: Repo): RepoReads => {
    let reads = readsByRepoId.get(repo.id)
    if (!reads) {
      const repoRefs = createWorkspaceCleanupRepoRefs(repo, signal)
      const reuse = evidencePass?.forRepo(repo, prCache, repoRefs, signal)
      reads = { repoRefs, reuse, readActivity: createActivityReader(reuse, signal) }
      readsByRepoId.set(repo.id, reads)
    }
    return reads
  }
  const readCompanion = async ({
    member,
    pathKeys
  }: ReturnType<typeof listCompanionCheckouts>[number]): Promise<CleanupCompanion> => {
    const registered = member.repoId
      ? store.getRepoForHost?.(member.repoId, LOCAL_EXECUTION_HOST_ID)
      : undefined
    const repo = registered ?? {
      id: member.sourcePath,
      path: member.sourcePath,
      displayName: member.displayName,
      badgeColor: '',
      addedAt: 0
    }
    try {
      const { localGitOptions } = await listing.listRepo(repo)
      const checkouts = await listing.checkoutsByPath(repo)
      const listed = [...pathKeys].map((key) => checkouts.get(key)).find((row) => row !== undefined)
      const lockedByGit =
        listed !== undefined &&
        (await isWorkspaceCleanupLockedByGit(listed, { repo, localGitOptions }, signal))
      return { member, repo, listed, lockedByGit }
    } catch (error) {
      if (error instanceof WorkspaceCleanupScanCancelledError) {
        throw error
      }
      return { member, repo, lockedByGit: null }
    }
  }
  const checkoutSlots = new PrioritySemaphore(REPO_SCAN_CONCURRENCY * WORKTREE_SCAN_CONCURRENCY)
  return {
    forRepo,
    inCheckoutSlot: async (read) => {
      const release = await checkoutSlots.acquire(0)
      try {
        throwIfWorkspaceCleanupScanAborted(signal)
        return await read()
      } finally {
        release()
      }
    },
    companionsOf: (workspace) => Promise.all(listCompanionCheckouts(workspace).map(readCompanion)),
    baseRefOf: (member, workspace) =>
      member.baseRef ?? readProjectMemberBase(store, member, workspace)
  }
}

function createActivityReader(
  reuse: WorkspaceCleanupRepoEvidenceReuse | undefined,
  signal: AbortSignal | undefined
): RepoReads['readActivity'] {
  // Stat cannot cancel: after one timeout, use persisted activity rather than queueing more work on a hung mount.
  let statsUnavailable = false
  const fsActivityCache: WorkspaceCleanupFsActivityCache = new Map()
  return async (route, worktree) =>
    statsUnavailable
      ? resolvePersistedWorkspaceCleanupActivityWorktree(worktree)
      : resolveWorkspaceCleanupActivityWithTimeout(
          route,
          worktree,
          () => {
            statsUnavailable = true
            reuse?.markFilesystemStalled()
          },
          signal,
          fsActivityCache
        )
}

/** For workspaces made before each member recorded its base. */
function readProjectMemberBase(
  store: Pick<RuntimeStore, 'getProjects'>,
  { memberId }: TaskFolderMemberCheckout,
  { projectId }: Worktree
): string | undefined {
  const project = projectId ? store.getProjects?.().find(({ id }) => id === projectId) : undefined
  const member = project?.members?.find(({ id }) => id === memberId)
  return qualifyRefWithRemote(member?.defaultBaseBranch, member?.defaultRemote ?? 'origin')
}

const UNCHECKED_LOCAL_FILES: WorktreeAtRiskLocalFiles = {
  count: 0,
  samplePaths: [],
  complete: false
}

type CompanionEvidenceArgs = {
  repoReads: CleanupRepoReads
  worktree: Worktree
  route: WorkspaceCleanupGitRoute
  prCache: PRCacheView<PRInfo>
  coordinatorBranch?: string | null
  signal?: AbortSignal
}

/** Deleting a multi-repo workspace removes every repo's checkout, so its row answers for all of them. */
export async function withCompanionGitEvidence(
  readAnchor: () => Promise<WorkspaceCleanupGitEvidence>,
  args: CompanionEvidenceArgs & { companions: readonly CleanupCompanion[] }
): Promise<WorkspaceCleanupGitEvidence> {
  const { companions, repoReads } = args
  const [row, ...others] = await Promise.all([
    repoReads.inCheckoutSlot(readAnchor),
    ...companions.map((companion) =>
      repoReads.inCheckoutSlot(() => readCompanionEvidence(companion, args))
    )
  ])
  return others.reduce(
    (combined, evidence, index) =>
      combineEvidence(combined, evidence, companions[index].member.relativePath),
    row
  )
}

async function readCompanionEvidence(
  { member, repo, listed, lockedByGit }: CleanupCompanion,
  { repoReads, worktree, route, prCache, coordinatorBranch, signal }: CompanionEvidenceArgs
): Promise<WorkspaceCleanupGitEvidence> {
  const { repoRefs, reuse, readActivity } = repoReads.forRepo(repo)
  const checkout: Worktree = {
    ...mergeWorktree(
      repo.id,
      {
        path: member.checkoutPath,
        head: listed?.head ?? '',
        branch: listed?.branch ?? (member.branch ? `refs/heads/${member.branch}` : ''),
        isBare: false,
        isMainWorktree: false
      },
      undefined
    ),
    id: companionEvidenceId(worktree.id, member.relativePath),
    baseRef: repoReads.baseRefOf(member, worktree),
    // Orca records activity once for the whole workspace.
    lastActivityAt: worktree.lastActivityAt
  }
  // Only the reuse key compares activity.
  const companion = reuse ? await readActivity(route, checkout) : checkout
  const evidence = await readWorkspaceCleanupGitEvidence(
    companion,
    repo,
    route,
    prCache,
    repoRefs,
    signal,
    coordinatorBranch,
    reuse ? (parts) => reuse.read(companion, coordinatorBranch, parts) : undefined
  )
  const live = { ...companion, branch: evidence.branch ?? companion.branch }
  if (hasOpenCachedGitHubPR(live, repo, prCache)) {
    evidence.blockers.push('open-pr')
  }
  if (lockedByGit === null) {
    evidence.blockers.push('git-status-error')
  }
  return evidence
}

/** Keeps the row's own branch and missing-checkout state; everything else is the more careful of both. */
function combineEvidence(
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
    blockers: [...row.blockers, ...companion.blockers]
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
    companionMerged: getWorkspaceCleanupMergeReasons(companion).includes('merged')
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
    complete: own.complete && other.complete
  }
}
