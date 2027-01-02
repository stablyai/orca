import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  readWorkspaceReviewPR,
  type PRCacheView
} from '#shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Worktree } from '#shared/worktree/types'
import { isWorkspaceCleanupHeadLanded } from '#shared/workspace-cleanup/workspace-cleanup'
import { readLocalWorktreeGitDir } from './workspace-cleanup-activity'
import {
  createWorkspaceCleanupEvidenceReadBudget,
  type WorkspaceCleanupEvidenceReadBudget
} from './workspace-cleanup-git-evidence-budget'
import {
  evidenceRowWorktreeId,
  type WorkspaceCleanupEvidenceEntry as Entry,
  type WorkspaceCleanupEvidenceKeys as EvidenceKeys,
  type WorkspaceCleanupEvidenceRow
} from './workspace-cleanup-evidence-entry'
import type {
  WorkspaceCleanupGitEvidenceHalves,
  WorkspaceCleanupGitEvidenceParts,
  WorkspaceCleanupLocalGitEvidence,
  WorkspaceCleanupRefGitEvidence
} from './workspace-cleanup-git-evidence'
import {
  resolveWorkspaceCleanupBaseOid,
  type WorkspaceCleanupRepoRefs
} from './workspace-cleanup-merge-evidence'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  throwIfWorkspaceCleanupScanAborted,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

const DAY_MS = 24 * 60 * 60 * 1000
// Stagger the daily re-read across runs instead of one long pass.
const MAX_AGE_JITTER_MS = 6 * 60 * 60 * 1000

/** `'deferred'`: no evidence this pass, the row's Git read waits for a later pass's budget. */
type WorkspaceCleanupEvidenceRead = WorkspaceCleanupGitEvidenceHalves | 'deferred' | null

export type WorkspaceCleanupRepoEvidenceReuse = {
  read: (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined,
    parts: WorkspaceCleanupGitEvidenceParts
  ) => Promise<WorkspaceCleanupEvidenceRead>
  /** The checkout's filesystem stopped answering: read the repo's remaining rows fresh. */
  markFilesystemStalled: () => void
}

export type WorkspaceCleanupGitEvidencePass = {
  forRepo: (
    repo: Repo,
    prCache: PRCacheView<PRInfo>,
    repoRefs: WorkspaceCleanupRepoRefs,
    signal?: AbortSignal
  ) => WorkspaceCleanupRepoEvidenceReuse
  /** Keeps only rows this pass kept, so a would-remove row is always re-read. */
  commit: (keptWorktreeIds: Iterable<string>) => void
  /** False on user-asked runs (`run-now`, `cli`) so cold usage-limit reads are not throttled. */
  reusesEvidence?: boolean
}

/** Runner-only memo of kept rows' Git evidence; manual scans and removal rechecks never read it. */
export class WorkspaceCleanupGitEvidenceReuse {
  private entries = new Map<string, Entry>()
  private servedAt = new Map<string, number>()
  private backlog = 0

  /** The last committed pass ran out of budget with rows still unread or expired. */
  hasBacklog(): boolean {
    return this.backlog > 0
  }

  snapshot(): WorkspaceCleanupEvidenceRow[] {
    const { entries } = this
    return Array.from(this.servedAt, ([id, servedAt]) => ({ id, servedAt, entry: entries.get(id) }))
  }

  /** Expired answers are dropped, so a long closure cannot nominate many rows on them at once. */
  restore(rows: readonly WorkspaceCleanupEvidenceRow[], now: number): void {
    for (const { id, servedAt, entry } of rows) {
      this.servedAt.set(id, Math.min(servedAt, now))
      if (entry && isFresh(entry, id, now)) {
        this.entries.set(id, entry)
      }
    }
  }

  /** `readBudget` caps the rows this pass reads from Git; the rest keep their last answer or wait. */
  beginPass(options: {
    reuse: boolean
    now: number
    readBudget?: number
  }): WorkspaceCleanupGitEvidencePass {
    const prior = options.reuse ? this.entries : new Map<string, Entry>()
    const next = new Map<string, Entry>()
    const budget = createWorkspaceCleanupEvidenceReadBudget({
      priorServedAt: this.servedAt,
      limit: options.readBudget ?? Number.POSITIVE_INFINITY,
      now: options.now
    })
    const backlog = { count: 0 }
    return {
      reusesEvidence: options.reuse,
      forRepo: (repo, prCache, repoRefs, signal) =>
        repoEvidenceReuse({
          repo,
          prCache,
          repoRefs,
          signal,
          prior,
          next,
          budget,
          backlog,
          now: options.now
        }),
      commit: (keptWorktreeIds) => {
        this.servedAt = budget.servedAt()
        this.backlog = backlog.count
        const kept = new Set(keptWorktreeIds)
        this.entries = new Map([...next].filter(([id]) => kept.has(evidenceRowWorktreeId(id))))
      }
    }
  }
}

function repoEvidenceReuse(args: {
  repo: Repo
  prCache: PRCacheView<PRInfo>
  repoRefs: WorkspaceCleanupRepoRefs
  signal?: AbortSignal
  prior: ReadonlyMap<string, Entry>
  next: Map<string, Entry>
  budget: WorkspaceCleanupEvidenceReadBudget
  backlog: { count: number }
  now: number
}): WorkspaceCleanupRepoEvidenceReuse {
  const { repo, prCache, repoRefs, signal, prior, next, budget, backlog, now } = args
  const readKeys = async (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined,
    saved?: Entry
  ): Promise<EvidenceKeys | null> => {
    // Always re-verify prunable checkouts fresh on disk rather than reusing cached absence.
    // Without a listed HEAD, a moved checkout would look unchanged.
    if (worktree.prunable || !worktree.head) {
      return null
    }
    const [indexMtime, remotes] = await Promise.all([
      readWorktreeIndexMtime(worktree.path),
      repoRefs.remoteRefs()
    ])
    if (indexMtime === null || remotes === null) {
      return null
    }
    const review = readWorkspaceReviewPR(worktree, repo, prCache)
    const branchName = worktree.branch.replace(/^refs\/heads\//, '')
    const local = JSON.stringify([
      worktree.path,
      repo.path,
      worktree.branch,
      worktree.head,
      worktree.lastActivityAt,
      indexMtime,
      // orca.yaml shared directories are not keyed; a change there only delays a cleanup.
      repo.symlinkPaths ?? [],
      // Status reads upstream ahead/behind, and the upstream is usually the same-named remote branch.
      remotes.oidsByBranch.get(branchName) ?? []
    ])
    const reviewKey = JSON.stringify([
      coordinatorBranch ?? null,
      review
        ? [review.number, review.state, review.headSha, review.confirmedContainedHeadOid]
        : null
    ])
    // A fresh, unchanged landed row never compares drift again; skip base and coordinator ref lookups.
    if (
      saved?.landed &&
      saved.keys.local === local &&
      saved.keys.review === reviewKey &&
      isFresh(saved, worktree.id, now)
    ) {
      return { local, review: reviewKey, drift: saved.keys.drift, remotes: remotes.hash }
    }
    const [baseOid, coordinatorOid] = await Promise.all([
      resolveWorkspaceCleanupBaseOid(worktree, repo, repoRefs),
      coordinatorBranch ? repoRefs.commitOid(`refs/heads/${coordinatorBranch}`) : null
    ])
    return {
      local,
      review: reviewKey,
      drift: JSON.stringify([baseOid, coordinatorOid]),
      remotes: remotes.hash
    }
  }
  // The index read cannot cancel: after one timeout, stop queueing more on a hung mount.
  let filesystemStalled = false
  const readKeysWithinDeadline = async (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined,
    saved?: Entry
  ): Promise<EvidenceKeys | null> => {
    if (filesystemStalled) {
      return null
    }
    try {
      return await withWorkspaceCleanupTimeout(
        () => readKeys(worktree, coordinatorBranch, saved).catch(() => null),
        WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
        'Timed out reading the cleanup evidence fingerprint.',
        signal
      )
    } catch (error) {
      if (error instanceof WorkspaceCleanupScanCancelledError) {
        throw error
      }
      filesystemStalled = true
      console.warn('Workspace cleanup evidence fingerprint timed out', repo.id)
      return null
    }
  }
  return {
    markFilesystemStalled: () => {
      filesystemStalled = true
    },
    read: async (worktree, coordinatorBranch, parts) => {
      throwIfWorkspaceCleanupScanAborted(signal)
      const saved = prior.get(worktree.id)
      let keys: EvidenceKeys | null
      let entry: Entry | undefined
      let localReused = false
      if (!saved) {
        // Without a prior entry this row cannot reuse or be urgent; defer before stat/ref I/O.
        if (!budget.admit(worktree.id, false)) {
          backlog.count += 1
          return 'deferred'
        }
        keys = await readKeysWithinDeadline(worktree, coordinatorBranch)
      } else {
        keys = await readKeysWithinDeadline(worktree, coordinatorBranch, saved)
        entry = keys ? saved : undefined
        const localUnchanged = Boolean(keys && entry && entry.keys.local === keys.local)
        localReused = Boolean(localUnchanged && entry && isFresh(entry, worktree.id, now))
        if (localReused && entry && keys && refsReusable(entry, keys)) {
          budget.markCurrent(worktree.id)
          next.set(worktree.id, { ...entry, keys })
          return { local: entry.local, refs: entry.refs }
        }
        // One checkout's own change is rare and may free or protect it now; fleet-wide drift takes turns.
        const urgent = Boolean(
          keys && entry && (!localUnchanged || entry.keys.review !== keys.review)
        )
        if (!budget.admit(worktree.id, urgent)) {
          if (!localUnchanged || !entry) {
            backlog.count += 1
            // A changed row stays urgent next pass; one whose keys were unreadable is compared then, not re-read.
            next.set(worktree.id, saved)
            return 'deferred'
          }
          if (!localReused) {
            backlog.count += 1
          }
          // The old keys stay, so the row still reads as stale; a removal re-reads fresh anyway.
          next.set(worktree.id, entry)
          return { local: entry.local, refs: entry.refs }
        }
      }
      const local = localReused && entry ? entry.local : await parts.readLocal()
      if (!local) {
        return null
      }
      const refs = await parts.readRefs(local)
      if (keys && !local.incompleteLinkRead) {
        next.set(worktree.id, {
          keys,
          landed: isWorkspaceCleanupHeadLanded(refs.merge),
          readRemotes: readsRemoteRefs(local, refs),
          local: compactLocalEvidence(local),
          refs
        })
      }
      return { local, refs }
    }
  }
}

function isFresh(entry: Entry, worktreeId: string, now: number): boolean {
  const age = now - entry.local.checkedAt
  // A clock set back would otherwise stretch the entry's life.
  return age >= 0 && age < maxReuseAgeMs(worktreeId)
}

function refsReusable(entry: Entry, keys: EvidenceKeys): boolean {
  if (entry.keys.review !== keys.review) {
    return false
  }
  // A base that moves forward can land work but never unland it; removal re-reads anyway.
  if (entry.landed) {
    return true
  }
  return (
    entry.keys.drift === keys.drift && (!entry.readRemotes || entry.keys.remotes === keys.remotes)
  )
}

/** Mirrors the ref read: only a clean, unlanded HEAD with nothing ahead of its upstream asks the remotes. */
function readsRemoteRefs(
  local: WorkspaceCleanupLocalGitEvidence,
  refs: WorkspaceCleanupRefGitEvidence
): boolean {
  return (
    !isWorkspaceCleanupHeadLanded(refs.merge) &&
    local.clean &&
    !(local.upstreamAhead !== null && local.upstreamAhead > 0)
  )
}

function maxReuseAgeMs(worktreeId: string): number {
  const bucket = createHash('sha1').update(worktreeId).digest().readUInt32BE(0)
  return DAY_MS - (bucket % MAX_AGE_JITTER_MS)
}

// Run rows need only the count and samples; removal re-reads the full list.
function compactLocalEvidence(
  local: WorkspaceCleanupLocalGitEvidence
): WorkspaceCleanupLocalGitEvidence {
  if (!local.atRiskLocalFiles.paths) {
    return local
  }
  const { paths: _paths, ...summary } = local.atRiskLocalFiles
  return { ...local, atRiskLocalFiles: summary }
}

/** Git rewrites the index on add, commit, stash, reset and checkout, which can clear a protection. */
async function readWorktreeIndexMtime(worktreePath: string): Promise<number | null> {
  const gitPath = path.join(worktreePath, '.git')
  const gitDir =
    (await readLocalWorktreeGitDir(worktreePath, gitPath, (file) => readFile(file, 'utf8'))) ??
    gitPath
  try {
    return (await stat(path.join(gitDir, 'index'))).mtimeMs
  } catch {
    return null
  }
}
