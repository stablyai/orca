import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { PRCacheView } from '../../../shared/sidebar-list/feed-facts/workspace-review-facts'
import type { Worktree } from '../../../shared/worktree/types'
import { isWorkspaceCleanupHeadLanded } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { startSpan } from '../../observability/tracer'
import type {
  WorkspaceCleanupGitEvidenceHalves,
  WorkspaceCleanupGitEvidenceParts,
  WorkspaceCleanupLocalGitEvidence
} from './workspace-cleanup-git-evidence'
import {
  createWorkspaceCleanupEvidenceReadBudget,
  type WorkspaceCleanupEvidenceReadBudget
} from './workspace-cleanup-git-evidence-budget'
import {
  createWorkspaceCleanupEvidenceKeyReader,
  type WorkspaceCleanupEvidenceKeys
} from './workspace-cleanup-git-evidence-keys'
import {
  readWorkspaceCleanupGitEvidenceSnapshot,
  writeWorkspaceCleanupGitEvidenceSnapshot,
  type WorkspaceCleanupGitEvidenceEntry as Entry
} from './workspace-cleanup-git-evidence-snapshot'
import {
  REUSABLE_WORKSPACE_CLEANUP_REFS,
  workspaceCleanupLocalMiss,
  workspaceCleanupRefsOutcome,
  workspaceCleanupRefsReadRemotes
} from './workspace-cleanup-git-evidence-staleness'
import type { WorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  createWorkspaceCleanupStallLatch,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

type ReuseCounts = Map<string, number>

/** `'deferred'`: no evidence this pass, the row's Git read waits for a later pass's budget. */
export type WorkspaceCleanupEvidenceRead = WorkspaceCleanupGitEvidenceHalves | 'deferred' | null

export type WorkspaceCleanupRepoEvidenceReuse = {
  read: (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined,
    parts: WorkspaceCleanupGitEvidenceParts
  ) => Promise<WorkspaceCleanupEvidenceRead>
  /** The checkout's filesystem stopped answering: read the repo's rows fresh until `pendingRead` settles. */
  markFilesystemStalled: (pendingRead: Promise<unknown>) => void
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
  private restore: Promise<Map<string, Entry>> | null = null
  private restoreSettled = false
  /** The saved rows never arrived, so the file still holds more than a budgeted pass reads. */
  private restoreMissed = false

  /** `snapshotDirectory` persists kept rows so a restart need not re-read every workspace;
   *  `signal` releases a pass still waiting for them when the owner stops. */
  constructor(
    private readonly snapshotDirectory?: string,
    private readonly signal?: AbortSignal
  ) {}

  /** The last committed pass ran out of budget with rows still unread or expired. */
  hasBacklog(): boolean {
    return this.backlog > 0
  }

  /** The first reusing pass restores the last saved one; `readBudget` caps the rows a pass reads from Git,
   *  the rest keep their last answer or wait. */
  async beginPass(options: {
    reuse: boolean
    now: number
    readBudget?: number
  }): Promise<WorkspaceCleanupGitEvidencePass> {
    await this.restoreSnapshot(options.reuse)
    const prior = options.reuse ? this.entries : new Map<string, Entry>()
    const next = new Map<string, Entry>()
    const counts: ReuseCounts = new Map()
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
          counts,
          now: options.now
        }),
      commit: (keptWorktreeIds) => {
        this.servedAt = budget.servedAt()
        this.backlog = backlog.count
        const kept = new Map<string, Entry>()
        for (const id of keptWorktreeIds) {
          const entry = next.get(id)
          if (entry) {
            kept.set(id, entry)
          }
        }
        this.entries = kept
        recordReuseCounts(counts, { reuse: options.reuse, prior: prior.size, kept: kept.size })
        // Keep the old file until a pass reads every row, rather than replace it with one budget's worth.
        if (this.restoreMissed && backlog.count === 0) {
          this.restoreMissed = false
        }
        if (this.snapshotDirectory && !this.restoreMissed && !this.signal?.aborted) {
          writeWorkspaceCleanupGitEvidenceSnapshot(this.snapshotDirectory, kept).catch((error) =>
            console.warn('[workspace-cleanup] Could not save Git evidence', error)
          )
        }
      }
    }
  }

  /** Waits a bounded time for the saved rows; a fresh pass, a timeout or an error reads fresh instead,
   *  and a restore that answers after that is ignored, so it never replaces newer evidence. */
  private async restoreSnapshot(reuse: boolean): Promise<void> {
    const directory = this.snapshotDirectory
    if (this.restoreSettled || !directory) {
      return
    }
    if (!reuse) {
      // This pass reads every row fresh and its commit saves them, superseding the file.
      this.restoreSettled = true
      return
    }
    this.restore ??= readWorkspaceCleanupGitEvidenceSnapshot(directory)
    try {
      const restored = await withWorkspaceCleanupTimeout(
        () => this.restore!,
        WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
        'Timed out reading saved Git evidence.',
        this.signal
      )
      // A fresh pass that committed while this one waited holds newer evidence.
      if (!this.restoreSettled) {
        this.entries = restored
      }
    } catch (error) {
      if (error instanceof WorkspaceCleanupScanCancelledError) {
        throw error
      }
      console.warn('[workspace-cleanup] Could not read saved Git evidence', error)
      this.restoreMissed = true
    }
    this.restoreSettled = true
    this.restore = null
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
  counts: ReuseCounts
  now: number
}): WorkspaceCleanupRepoEvidenceReuse {
  const { repo, signal, prior, next, budget, backlog, counts, now } = args
  const readKeys = createWorkspaceCleanupEvidenceKeyReader(
    repo,
    args.prCache,
    args.repoRefs,
    signal
  )
  const stall = createWorkspaceCleanupStallLatch()
  const readKeysWithinDeadline = async (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined
  ): Promise<WorkspaceCleanupEvidenceKeys | null> => {
    if (stall.isStalled()) {
      return null
    }
    const read = readKeys(worktree, coordinatorBranch).catch(() => null)
    try {
      return await withWorkspaceCleanupTimeout(
        () => read,
        WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
        'Timed out reading the cleanup evidence fingerprint.',
        signal
      )
    } catch (error) {
      if (error instanceof WorkspaceCleanupScanCancelledError) {
        throw error
      }
      stall.holdUntilSettled(read)
      console.warn('Workspace cleanup evidence fingerprint timed out', repo.id)
      return null
    }
  }
  const count = (key: string): void => {
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return {
    markFilesystemStalled: stall.holdUntilSettled,
    read: async (worktree, coordinatorBranch, parts) => {
      const keys = await readKeysWithinDeadline(worktree, coordinatorBranch)
      const entry = keys ? prior.get(worktree.id) : undefined
      const localMiss = workspaceCleanupLocalMiss(keys, entry, worktree.id, now)
      count(localMiss ? `local.miss.${localMiss}` : 'local.hit')
      const refsOutcome =
        !localMiss && keys && entry
          ? workspaceCleanupRefsOutcome(entry, keys, worktree.id, now)
          : 'local'
      if (keys && entry && REUSABLE_WORKSPACE_CLEANUP_REFS.has(refsOutcome)) {
        count(`refs.hit.${refsOutcome}`)
        budget.markCurrent(worktree.id)
        // Reused ref reads keep the base and remotes they were proved against, so a later run still sees them moved.
        next.set(worktree.id, {
          ...entry,
          keys: { ...keys, drift: entry.keys.drift, remotes: entry.keys.remotes }
        })
        return { local: entry.local, refs: entry.refs }
      }
      const localUnchanged = localMiss === null || localMiss === 'expired'
      // One checkout's own change is rare and may free or protect it now; fleet-wide drift takes turns.
      const urgent = Boolean(
        keys && entry && (!localUnchanged || entry.keys.review !== keys.review)
      )
      if (!budget.admit(worktree.id, urgent)) {
        count('budget.deferred')
        if (!localUnchanged || !entry) {
          backlog.count += 1
          if (entry) {
            // Old keys keep it reading as changed, so it stays urgent next pass instead of rejoining the queue.
            next.set(worktree.id, entry)
          }
          return 'deferred'
        }
        if (localMiss === 'expired') {
          backlog.count += 1
        }
        // The old keys stay, so the row still reads as stale; a removal re-reads fresh anyway.
        next.set(worktree.id, entry)
        return { local: entry.local, refs: entry.refs }
      }
      const local = !localMiss && entry ? entry.local : await parts.readLocal()
      if (!local) {
        return null
      }
      count(`refs.miss.${refsOutcome}`)
      const refs = await parts.readRefs(local)
      if (keys) {
        next.set(worktree.id, {
          keys,
          landed: isWorkspaceCleanupHeadLanded(refs.merge),
          readRemotes: workspaceCleanupRefsReadRemotes(local, refs),
          // The pass start, never later than the read, so the re-read comes due early rather than late.
          refsCheckedAt: now,
          local: compactLocalEvidence(local),
          refs
        })
      }
      return { local, refs }
    }
  }
}

/** One span per committed pass, so traces show the hit rate and why rows were read fresh. */
function recordReuseCounts(
  counts: ReuseCounts,
  pass: { reuse: boolean; prior: number; kept: number }
): void {
  const attributes: Record<string, unknown> = {
    'evidence_reuse.enabled': pass.reuse,
    'evidence_reuse.prior_rows': pass.prior,
    'evidence_reuse.kept_rows': pass.kept
  }
  for (const [key, value] of counts) {
    attributes[`evidence_reuse.${key}`] = value
  }
  startSpan('workspaceCleanup.evidenceReuse', { attributes }).end()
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
