import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import type { PRCacheView } from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import type { GitWorktreeInfo, Worktree } from '#shared/worktree/types'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  confirmedStoppedDistro,
  distroKeptStopped
} from '../../../git/worktrees/catalog/worktree-stopped-distro'
import { mergeWorktree } from '../../catalog/worktree-metadata-merge'
import {
  persistedWorkspaceCleanupActivity,
  resolveWorkspaceCleanupActivityWithTimeout,
  type WorkspaceCleanupActivity,
  type WorkspaceCleanupFsActivityCache
} from './workspace-cleanup-activity'
import { resolveProjectMemberBase } from './workspace-cleanup-companion-base'
import {
  collectUnmergedRepos,
  combineCompanionEvidence,
  combineFolderMembersEvidence
} from './workspace-cleanup-companion-evidence-merge'
import { listCompanionCheckouts } from './workspace-cleanup-companion-checkouts'
import { inspectFolderTaskRootExtraFiles } from './workspace-cleanup-folder-task'
import { companionEvidenceId } from './workspace-cleanup-evidence-entry'
import {
  createEmptyWorkspaceCleanupGitEvidence,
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
  readActivity: (
    route: WorkspaceCleanupGitRoute,
    worktree: Worktree,
    isCompanion?: boolean
  ) => Promise<WorkspaceCleanupActivity>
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
  baseRefOf: (companion: CleanupCompanion, workspace: Worktree) => Promise<string | undefined>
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
      reads = { repoRefs, reuse, readActivity: createActivityReader(repo, reuse, signal) }
      readsByRepoId.set(repo.id, reads)
    }
    return reads
  }
  const readCompanion = async ({
    member,
    pathKeys
  }: ReturnType<typeof listCompanionCheckouts>[number]): Promise<CleanupCompanion> => {
    const registered = member.repoId
      ? store.getRepoForHost(member.repoId, LOCAL_EXECUTION_HOST_ID)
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
    baseRefOf: async ({ member, repo }, workspace) =>
      member.baseRef ??
      resolveProjectMemberBase(store, member, workspace, forRepo(repo).repoRefs, signal)
  }
}

function createActivityReader(
  repo: Repo,
  reuse: WorkspaceCleanupRepoEvidenceReuse | undefined,
  signal: AbortSignal | undefined
): RepoReads['readActivity'] {
  // Stat cannot cancel: after one timeout, use persisted activity rather than queueing more work on a hung mount.
  let statsUnavailable = false
  const fsActivityCache: WorkspaceCleanupFsActivityCache = new Map()
  return async (route, worktree, isCompanion = false) =>
    statsUnavailable
      ? persistedWorkspaceCleanupActivity(worktree)
      : resolveWorkspaceCleanupActivityWithTimeout(
          route,
          worktree,
          () => {
            statsUnavailable = true
            reuse?.markFilesystemStalled()
          },
          signal,
          fsActivityCache,
          // A companion is a Git checkout even if its project is now a plain folder.
          !isCompanion && isFolderRepo(repo)
        )
}

/** A multi-repo workspace was last used when any of its checkouts was. */
export async function readActivityWithCompanions(
  repoReads: CleanupRepoReads,
  route: WorkspaceCleanupGitRoute,
  {
    repo,
    worktree,
    companions
  }: { repo: Repo; worktree: Worktree; companions: readonly CleanupCompanion[] }
): Promise<
  WorkspaceCleanupActivity & {
    companionActivityUnreadable: boolean
    unreadableActivityRepos: string[]
  }
> {
  const own = await repoReads.forRepo(repo).readActivity(route, worktree)
  let used = own.worktree
  let companionActivityUnreadable = false
  const unreadableActivityRepos: string[] = []
  for (const { member, repo: memberRepo } of companions) {
    // Reading would boot a stopped distro.
    if (await distroKeptStopped(member.checkoutPath)) {
      companionActivityUnreadable = true
      unreadableActivityRepos.push(member.relativePath)
      continue
    }
    const companion = await repoReads
      .forRepo(memberRepo)
      .readActivity(route, { ...used, path: member.checkoutPath }, true)
    used = { ...used, lastActivityAt: companion.worktree.lastActivityAt }
    if (companion.activityUnreadable) {
      companionActivityUnreadable = true
      unreadableActivityRepos.push(member.relativePath)
    }
  }
  return {
    worktree: used,
    activityUnreadable: own.activityUnreadable || companionActivityUnreadable,
    companionActivityUnreadable,
    unreadableActivityRepos
  }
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
  if (others.length === 0) {
    return row
  }
  const folders = companions.map(({ member }) => member.relativePath)
  const unmergedRepos = collectUnmergedRepos([
    { folder: '.', evidence: row },
    ...others.map((evidence, index) => ({ folder: folders[index], evidence }))
  ])
  return {
    ...others.reduce(
      (combined, evidence, index) => combineCompanionEvidence(combined, evidence, folders[index]),
      row
    ),
    blockersByRepo: Object.fromEntries([
      ['.', row.blockers],
      ...others.map(({ blockers }, index) => [folders[index], blockers])
    ]),
    ...(unmergedRepos ? { unmergedRepos } : {})
  }
}

/** Evaluates all Git checkouts plus stray root files of a folder-project task workspace as one unit. */
export async function withFolderTaskMembersGitEvidence(
  args: CompanionEvidenceArgs & {
    companions: readonly CleanupCompanion[]
    taskFolderRoot: string
    allMembers: readonly TaskFolderMemberCheckout[]
  }
): Promise<WorkspaceCleanupGitEvidence> {
  const { companions, repoReads, taskFolderRoot, allMembers, signal } = args
  if (companions.length === 0) {
    return { ...createEmptyWorkspaceCleanupGitEvidence(), blockers: ['git-status-error'] }
  }
  const [memberEvidences, rootCheck] = await Promise.all([
    Promise.all(
      companions.map((companion) =>
        repoReads.inCheckoutSlot(() => readCompanionEvidence(companion, args))
      )
    ),
    inspectFolderTaskRootExtraFiles({ taskFolderRoot, members: allMembers, signal })
  ])
  const combined = combineFolderMembersEvidence(
    companions.map(({ member }, index) => ({
      folder: member.relativePath,
      evidence: memberEvidences[index]
    }))
  )
  if (rootCheck.kind === 'extra-files') {
    return {
      ...combined,
      extraRootFiles: rootCheck.extraRootFiles,
      blockers: [...combined.blockers, 'extra-root-files']
    }
  }
  if (rootCheck.kind === 'wsl-stopped') {
    return {
      ...combined,
      stoppedWslDistro: combined.stoppedWslDistro ?? rootCheck.distro,
      blockers: [...combined.blockers, 'wsl-stopped']
    }
  }
  if (rootCheck.kind === 'unreadable') {
    return {
      ...combined,
      clean: null,
      blockers: [...combined.blockers, 'git-status-error']
    }
  }
  return combined
}

async function readCompanionEvidence(
  companion: CleanupCompanion,
  { repoReads, worktree, route, prCache, coordinatorBranch, signal }: CompanionEvidenceArgs
): Promise<WorkspaceCleanupGitEvidence> {
  const { member, repo, listed, lockedByGit } = companion
  if (await distroKeptStopped(member.checkoutPath)) {
    return {
      ...createEmptyWorkspaceCleanupGitEvidence(),
      stoppedWslDistro: await confirmedStoppedDistro(member.checkoutPath),
      blockers: ['wsl-stopped']
    }
  }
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
    baseRef: await repoReads.baseRefOf(companion, worktree),
    // Orca records activity once for the whole workspace.
    lastActivityAt: worktree.lastActivityAt
  }
  // Only the reuse key compares activity.
  const current = reuse ? (await readActivity(route, checkout, true)).worktree : checkout
  const evidence = await readWorkspaceCleanupGitEvidence(
    current,
    repo,
    route,
    prCache,
    repoRefs,
    signal,
    coordinatorBranch,
    reuse ? (parts) => reuse.read(current, coordinatorBranch, parts) : undefined
  )
  const live = { ...current, branch: evidence.branch ?? current.branch }
  if (hasOpenCachedGitHubPR(live, repo, prCache)) {
    evidence.blockers.push('open-pr')
  }
  if (evidence.atRiskLocalFiles?.trackedEdits && !evidence.blockers.includes('dirty-files')) {
    evidence.blockers.push('dirty-files')
  }
  if (lockedByGit === true) {
    evidence.blockers.push('locked-by-git')
  } else if (lockedByGit === null) {
    evidence.blockers.push('git-status-error')
  }
  return evidence
}
