import { lstat } from 'node:fs/promises'
import { isFileMissing } from '#shared/errors/errno-code'
import { listAutostashedEdits } from '../../../git/worktrees/removal/autostashed-edits'
import { listHiddenTrackedEdits } from '../../../git/worktrees/removal/hidden-tracked-edits'
import {
  onWslDistroGateNote,
  wasWslDistroMayHaveStoppedSince
} from '../../../wsl/discovery/wsl-background-distro-gate'
import {
  blockedWslGitForPath,
  wslGitDistroForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { getStatus } from '../../../git/source-control/status/status-read'
import { withRepositoryGitCause } from '../../../git/repository-git-cause'
import type { GitStatusResult } from '#shared/git/status/git-status-types'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { PRCacheView } from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import {
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupMergeEvidence
} from '#shared/workspace-cleanup/workspace-cleanup'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  readWorkspaceCleanupMergeEvidence,
  readWorkspaceCleanupUnpushedCommitCount,
  type WorkspaceCleanupRepoRefs
} from './workspace-cleanup-merge-evidence'
import type { LocalProjectWorktreeGitOptions } from '../../execution-host/project-runtime-git-options'
import { isMissingPrunableWorktreeRegistration } from '../../removal/worktree-prunable-git-file'
import {
  hasWorktreeAtRiskLocalFiles,
  type WorktreeAtRiskLocalFiles
} from '#shared/worktree/removal/at-risk-local-files'
import { readWorktreeAtRiskLocalFiles } from '../../../git/worktrees/removal/worktree-at-risk-local-files'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  throwIfWorkspaceCleanupScanAborted,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'
import { readCleanupLinkPaths } from '../../../git/worktrees/content-paths/worktree-shared-directories'
import {
  resolveWorkspaceCleanupWorktreeGitRoute,
  type WorkspaceCleanupGitRoute
} from './workspace-cleanup-git-route'

export type WorkspaceCleanupGitEvidence = {
  clean: boolean | null
  upstreamAhead: number | null
  upstreamBehind: number | null
  checkedAt: number | null
  dirtyFileCount?: number | null
  merge?: WorkspaceCleanupMergeEvidence
  headOnRemote?: boolean
  atRiskLocalFiles: WorktreeAtRiskLocalFiles | null
  /** Live branch ref from `git status` (`''` when detached); absent when Git was not read. */
  branch?: string
  missingCheckout?: boolean
  stoppedWslDistro?: string
  incompleteLinkRead?: boolean
  blockers: WorkspaceCleanupBlocker[]
  blockersByRepo?: Record<string, WorkspaceCleanupBlocker[]>
}

/** Unique changed paths; null when the status read was capped, since the total is then unknown. */
export function countWorkspaceCleanupDirtyFiles(
  status: Pick<GitStatusResult, 'entries' | 'didHitLimit'>
): number | null {
  return status.didHitLimit ? null : new Set(status.entries.map((entry) => entry.path)).size
}

export function createEmptyWorkspaceCleanupGitEvidence(): WorkspaceCleanupGitEvidence {
  return {
    clean: null,
    upstreamAhead: null,
    upstreamBehind: null,
    checkedAt: null,
    atRiskLocalFiles: null,
    blockers: []
  }
}

/** Reads of the checkout itself: status and the ignored-file listing. */
export type WorkspaceCleanupLocalGitEvidence = {
  clean: boolean
  upstreamAhead: number | null
  upstreamBehind: number | null
  checkedAt: number
  dirtyFileCount: number | null
  atRiskLocalFiles: WorktreeAtRiskLocalFiles
  /** Live branch ref from `git status` (`''` when detached). */
  branch?: string
  missingCheckout?: boolean
  incompleteLinkRead?: boolean
}

/** Reads that depend on other refs: the base, coordinator, review and remotes. */
export type WorkspaceCleanupRefGitEvidence = {
  merge?: WorkspaceCleanupMergeEvidence
  unpushed: 'unpushed-commits' | 'unknown-base' | null
  /** HEAD is reachable from a local remote-tracking ref (as of the last fetch). */
  headOnRemote?: boolean
}

export type WorkspaceCleanupGitEvidenceHalves = {
  local: WorkspaceCleanupLocalGitEvidence
  refs: WorkspaceCleanupRefGitEvidence
}

export type WorkspaceCleanupGitEvidenceParts = {
  /** Null when status could not be read. */
  readLocal: () => Promise<WorkspaceCleanupLocalGitEvidence | null>
  readRefs: (local: WorkspaceCleanupLocalGitEvidence) => Promise<WorkspaceCleanupRefGitEvidence>
}

/** `'deferred'`: a budgeted pass left this row's read for later, so it has no evidence yet. */
export type WorkspaceCleanupGitEvidenceReader = (
  parts: WorkspaceCleanupGitEvidenceParts
) => Promise<WorkspaceCleanupGitEvidenceHalves | 'deferred' | null>

async function readBothHalves(
  parts: WorkspaceCleanupGitEvidenceParts
): Promise<WorkspaceCleanupGitEvidenceHalves | null> {
  const local = await parts.readLocal()
  return local ? { local, refs: await parts.readRefs(local) } : null
}

export function readWorkspaceCleanupGitEvidence(
  ...args: Parameters<typeof readGitEvidence>
): Promise<WorkspaceCleanupGitEvidence> {
  // The runner's outer cause wins, so this names only dialog and RPC scans.
  return withRepositoryGitCause(
    args[0].path,
    {},
    { family: 'cleanup', reason: 'cleanup-scan', cache: 'uncached' },
    () => readGitEvidence(...args)
  )
}

async function readGitEvidence(
  worktree: Worktree,
  repo: Repo,
  repoRoute: WorkspaceCleanupGitRoute,
  prCache: PRCacheView<PRInfo>,
  repoRefs: WorkspaceCleanupRepoRefs,
  signal?: AbortSignal,
  coordinatorBranch?: string | null,
  readHalves: WorkspaceCleanupGitEvidenceReader = readBothHalves,
  localGitOptions?: LocalProjectWorktreeGitOptions
): Promise<WorkspaceCleanupGitEvidence> {
  const route = resolveWorkspaceCleanupWorktreeGitRoute(repoRoute, worktree, repo)
  if (route.kind === 'host-mismatch') {
    // Refusing beats reading one host's checkout and labelling the row with the other's.
    console.warn(
      `Workspace cleanup skipped git for ${worktree.id}: listed on ${route.listedHostId}, owned by ${route.hostId}`
    )
    return gitStatusErrorEvidence()
  }
  // An unreachable remote host is an error, never a licence to read this machine's checkout.
  if (route.kind === 'ssh') {
    return gitStatusErrorEvidence()
  }
  const halves = await readHalves({
    readLocal: () => readLocalGitEvidence(worktree, repo, signal, localGitOptions),
    readRefs: (local) =>
      readRefGitEvidence(worktree, repo, prCache, repoRefs, local, signal, coordinatorBranch)
  })
  if (halves === 'deferred') {
    // Unread is not an error: absent evidence keeps the workspace without blaming Git.
    return createEmptyWorkspaceCleanupGitEvidence()
  }
  return halves ? combineGitEvidence(halves) : gitStatusErrorEvidence()
}

function gitStatusErrorEvidence(): WorkspaceCleanupGitEvidence {
  return { ...createEmptyWorkspaceCleanupGitEvidence(), blockers: ['git-status-error'] }
}

async function readLocalGitEvidence(
  worktree: Worktree,
  repo: Repo,
  signal: AbortSignal | undefined,
  localGitOptions: LocalProjectWorktreeGitOptions | undefined
): Promise<WorkspaceCleanupLocalGitEvidence | null> {
  const checkedAt = Date.now()
  const read = <T>(run: (signal: AbortSignal) => Promise<T>, message: string) =>
    withWorkspaceCleanupTimeout(run, WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS, message, signal).catch(
      (error: unknown) => {
        if (error instanceof WorkspaceCleanupScanCancelledError) {
          throw error
        }
        return null
      }
    )
  if (worktree.prunable === true && !isFolderRepo(repo)) {
    const missing = await read(
      () => isMissingPrunableWorktreeRegistration(worktree, localGitOptions),
      'Timed out checking missing worktree path.'
    )
    if (!missing) {
      return null
    }
    return {
      clean: true,
      upstreamAhead: null,
      upstreamBehind: null,
      checkedAt,
      dirtyFileCount: 0,
      atRiskLocalFiles: { count: 0, samplePaths: [], complete: true },
      missingCheckout: true
    }
  }
  // A stalled settings read must not consume Git's budget or hide unverified links.
  const links = await read(
    (wait) => readCleanupLinkPaths(repo, { wait, scan: signal }),
    'Timed out reading shared directories.'
  )
  const sharedLinkPaths = links ?? repo.symlinkPaths
  const status = await read(
    (signal) =>
      getStatus(worktree.path, {
        admissionTier: 'background',
        includeLineStats: false,
        signal,
        ...(sharedLinkPaths?.length ? { sharedLinkPaths } : {})
      }),
    'Timed out reading git status.'
  )
  if (!status?.upstreamStatus) {
    return null
  }
  const { hasUpstream, ahead, behind } = status.upstreamStatus
  return {
    clean: status.entries.length === 0,
    incompleteLinkRead: links === null,
    upstreamAhead: hasUpstream ? ahead : null,
    upstreamBehind: hasUpstream ? behind : null,
    checkedAt,
    dirtyFileCount: countWorkspaceCleanupDirtyFiles(status),
    atRiskLocalFiles: await readCleanupAtRiskLocalFiles(worktree, repo, signal),
    branch: status.branch ?? ''
  }
}

async function readRefGitEvidence(
  worktree: Worktree,
  repo: Repo,
  prCache: PRCacheView<PRInfo>,
  repoRefs: WorkspaceCleanupRepoRefs,
  local: WorkspaceCleanupLocalGitEvidence,
  signal: AbortSignal | undefined,
  coordinatorBranch: string | null | undefined
): Promise<WorkspaceCleanupRefGitEvidence> {
  const missingCheckout = local.missingCheckout === true
  const effectiveWorktree =
    local.branch !== undefined ? { ...worktree, branch: local.branch } : worktree
  let headOid: string | undefined
  const merge = await readWorkspaceCleanupMergeEvidence(
    effectiveWorktree,
    repo,
    prCache,
    repoRefs,
    signal,
    coordinatorBranch,
    {
      ...(missingCheckout ? { missingCheckout: true } : {}),
      onHeadOid: (oid) => {
        headOid = oid
      }
    }
  )
  const mergeField = merge ? { merge } : {}
  // Commits already in the base, a merged review or the coordinator's branch are not at risk, even after a squash rewrote them.
  if (isWorkspaceCleanupHeadLanded(merge)) {
    return { ...mergeField, unpushed: null }
  }
  if (local.upstreamAhead !== null && local.upstreamAhead > 0) {
    return { ...mergeField, unpushed: 'unpushed-commits' }
  }
  if (!local.clean) {
    return { ...mergeField, unpushed: null }
  }
  // A deleted remote branch still reads as an upstream 0 ahead; only `--remotes` proves the commits exist there.
  const unpushedCommitCount = await readWorkspaceCleanupUnpushedCommitCount(
    effectiveWorktree,
    repo,
    repoRefs,
    missingCheckout,
    signal,
    headOid
  )
  return {
    ...mergeField,
    unpushed:
      unpushedCommitCount === null
        ? 'unknown-base'
        : unpushedCommitCount > 0
          ? 'unpushed-commits'
          : null,
    ...(unpushedCommitCount === 0 ? { headOnRemote: true } : {})
  }
}

function combineGitEvidence({
  local,
  refs
}: WorkspaceCleanupGitEvidenceHalves): WorkspaceCleanupGitEvidence {
  const blockers: WorkspaceCleanupBlocker[] = [
    ...(local.clean ? [] : (['dirty-files'] as const)),
    ...(refs.unpushed ? [refs.unpushed] : []),
    ...(hasWorktreeAtRiskLocalFiles(local.atRiskLocalFiles) ? (['ignored-files'] as const) : [])
  ]
  return {
    clean: local.clean,
    upstreamAhead: local.upstreamAhead,
    upstreamBehind: local.upstreamBehind,
    checkedAt: local.checkedAt,
    dirtyFileCount: local.dirtyFileCount,
    ...(refs.merge ? { merge: refs.merge } : {}),
    ...(refs.headOnRemote ? { headOnRemote: true } : {}),
    atRiskLocalFiles: local.atRiskLocalFiles,
    ...(local.branch !== undefined ? { branch: local.branch } : {}),
    ...(local.missingCheckout ? { missingCheckout: true } : {}),
    blockers
  }
}

async function readCleanupAtRiskLocalFiles(
  worktree: Worktree,
  repo: Repo,
  signal?: AbortSignal
): Promise<WorktreeAtRiskLocalFiles> {
  try {
    return await readWorktreeAtRiskLocalFiles({
      worktreePath: worktree.path,
      mainCheckoutPath: repo.path,
      protectTrackedEdits: true,
      gitOptions: { admissionTier: 'background', ...(signal ? { signal } : {}) },
      deadlineMs: WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS
    })
  } catch (error) {
    throwIfWorkspaceCleanupScanAborted(signal)
    throw error
  }
}

// Git's non-forced removal can discard these edits even when the checkout passes its status check.
export async function checkCleanupHiddenEdits(
  path: string,
  { signal, primary, unattended }: { signal?: AbortSignal; primary: boolean; unattended?: boolean }
): Promise<'uncommitted-changes' | 'git-unknown' | 'wsl-stopped' | null> {
  const deadline = WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS
  let unsubscribe: (() => void) | undefined
  let stop: AbortController | undefined
  try {
    return await withWorkspaceCleanupTimeout(
      async (checkSignal) => {
        const options = { signal: checkSignal }
        // Both readers touch the checkout directly, outside Git's admission check.
        if (unattended && process.platform === 'win32') {
          const startedAt = performance.now()
          const blocked = await blockedWslGitForPath(path, { leaseMs: 0 })
          if (blocked) {
            return blocked.state === 'stopped' ? 'wsl-stopped' : 'git-unknown'
          }
          checkSignal.throwIfAborted()
          const distro = wslGitDistroForPath(path)?.trim().toLowerCase()
          if (distro) {
            // A mapped drive can be rechecked after WSL reported the distro running.
            if (wasWslDistroMayHaveStoppedSince(distro, startedAt)) {
              return 'wsl-stopped'
            }
            stop = new AbortController()
            options.signal = AbortSignal.any([checkSignal, stop.signal])
            unsubscribe = onWslDistroGateNote((note) => {
              if (note.kind === 'stopped' && note.distro.trim().toLowerCase() === distro) {
                stop?.abort()
              }
            })
          }
        }
        const [hidden, stash] = await Promise.all([
          listHiddenTrackedEdits(path, options, deadline, 'cleanup'),
          listAutostashedEdits(path, options, deadline, 1)
        ])
        options.signal.throwIfAborted()
        if (hidden.paths.length || stash.paths.size) {
          return 'uncommitted-changes'
        }
        // Removal also finishes bookkeeping when the primary disappeared after the scan.
        if (
          (hidden.complete && stash.complete) ||
          (primary && (await lstat(path).then(() => false, isFileMissing)))
        ) {
          options.signal.throwIfAborted()
          return null
        }
        return 'git-unknown'
      },
      deadline,
      'Timed out checking hidden edits.',
      signal
    )
  } catch {
    return stop?.signal.aborted ? 'wsl-stopped' : 'git-unknown'
  } finally {
    unsubscribe?.()
  }
}
