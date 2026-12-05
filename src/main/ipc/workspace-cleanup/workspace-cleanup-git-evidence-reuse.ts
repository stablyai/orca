import { createHash } from 'node:crypto'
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
  createWorkspaceCleanupEvidenceKeyReader,
  type WorkspaceCleanupEvidenceKeys
} from './workspace-cleanup-git-evidence-keys'
import {
  readWorkspaceCleanupGitEvidenceSnapshot,
  writeWorkspaceCleanupGitEvidenceSnapshot,
  type WorkspaceCleanupGitEvidenceEntry as Entry
} from './workspace-cleanup-git-evidence-snapshot'
import type { WorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  createWorkspaceCleanupStallLatch,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
// Stagger the daily re-read across runs instead of one long pass.
const MAX_AGE_JITTER_MS = 6 * HOUR_MS
// The base moves on nearly every fetch; an unlanded row re-proves landing every few hours, not every run.
const DRIFT_REREAD_MS = 6 * HOUR_MS
const DRIFT_REREAD_JITTER_MS = 2 * HOUR_MS

type LocalMiss = 'no_keys' | 'no_entry' | 'changed' | 'expired'
type RefsOutcome = 'same' | 'landed' | 'recent' | 'review' | 'drift' | 'local'
const REUSABLE_REFS: ReadonlySet<RefsOutcome> = new Set(['same', 'landed', 'recent'])
type ReuseCounts = Map<string, number>

export type WorkspaceCleanupRepoEvidenceReuse = {
  read: (
    worktree: Worktree,
    coordinatorBranch: string | null | undefined,
    parts: WorkspaceCleanupGitEvidenceParts
  ) => Promise<WorkspaceCleanupGitEvidenceHalves | null>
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
}

/** Runner-only memo of kept rows' Git evidence; manual scans and removal rechecks never read it. */
export class WorkspaceCleanupGitEvidenceReuse {
  private entries = new Map<string, Entry>()
  private restored: Promise<void> | null = null

  /** `snapshotDirectory` persists kept rows so a restart need not re-read every workspace. */
  constructor(private readonly snapshotDirectory?: string) {}

  /** The first pass restores the last saved one; a missing or unreadable file restores nothing. */
  async beginPass(options: {
    reuse: boolean
    now: number
  }): Promise<WorkspaceCleanupGitEvidencePass> {
    const directory = this.snapshotDirectory
    this.restored ??= directory
      ? readWorkspaceCleanupGitEvidenceSnapshot(directory).then(
          (entries) => {
            this.entries = entries
          },
          (error) => console.warn('[workspace-cleanup] Could not read saved Git evidence', error)
        )
      : Promise.resolve()
    await this.restored
    const prior = options.reuse ? this.entries : new Map<string, Entry>()
    const next = new Map<string, Entry>()
    const counts: ReuseCounts = new Map()
    return {
      forRepo: (repo, prCache, repoRefs, signal) =>
        repoEvidenceReuse({
          repo,
          prCache,
          repoRefs,
          signal,
          prior,
          next,
          counts,
          now: options.now
        }),
      commit: (keptWorktreeIds) => {
        const kept = new Map<string, Entry>()
        for (const id of keptWorktreeIds) {
          const entry = next.get(id)
          if (entry) {
            kept.set(id, entry)
          }
        }
        this.entries = kept
        recordReuseCounts(counts, { reuse: options.reuse, prior: prior.size, kept: kept.size })
        if (this.snapshotDirectory) {
          writeWorkspaceCleanupGitEvidenceSnapshot(this.snapshotDirectory, kept).catch((error) =>
            console.warn('[workspace-cleanup] Could not save Git evidence', error)
          )
        }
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
  counts: ReuseCounts
  now: number
}): WorkspaceCleanupRepoEvidenceReuse {
  const { repo, signal, prior, next, counts, now } = args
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
      const localMiss = localMissOf(keys, entry, worktree.id, now)
      count(localMiss ? `local.miss.${localMiss}` : 'local.hit')
      const reusable = !localMiss && keys && entry ? { keys, entry } : null
      const local = reusable ? reusable.entry.local : await parts.readLocal()
      if (!local) {
        return null
      }
      const refsOutcome = reusable
        ? refsOutcomeOf(reusable.entry, reusable.keys, worktree.id, now)
        : 'local'
      count(`refs.${REUSABLE_REFS.has(refsOutcome) ? 'hit' : 'miss'}.${refsOutcome}`)
      const reusedRefs = reusable && REUSABLE_REFS.has(refsOutcome) ? reusable.entry : null
      const refs = reusedRefs ? reusedRefs.refs : await parts.readRefs(local)
      if (keys) {
        next.set(worktree.id, {
          // Reused ref reads keep the base they were proved against, so a later run still sees it moved.
          keys: reusedRefs ? { ...keys, drift: reusedRefs.keys.drift } : keys,
          landed: isWorkspaceCleanupHeadLanded(refs.merge),
          // The pass start, never later than the read, so the re-read comes due early rather than late.
          refsCheckedAt: reusedRefs ? reusedRefs.refsCheckedAt : now,
          local: compactLocalEvidence(local),
          refs
        })
      }
      return { local, refs }
    }
  }
}

function localMissOf(
  keys: WorkspaceCleanupEvidenceKeys | null,
  entry: Entry | undefined,
  worktreeId: string,
  now: number
): LocalMiss | null {
  if (!keys) {
    return 'no_keys'
  }
  if (!entry) {
    return 'no_entry'
  }
  if (entry.keys.local !== keys.local) {
    return 'changed'
  }
  return isWithinAge(
    entry.local.checkedAt,
    now,
    jitteredAgeMs(worktreeId, DAY_MS, MAX_AGE_JITTER_MS)
  )
    ? null
    : 'expired'
}

function refsOutcomeOf(
  entry: Entry,
  keys: WorkspaceCleanupEvidenceKeys,
  worktreeId: string,
  now: number
): RefsOutcome {
  if (entry.keys.review !== keys.review) {
    return 'review'
  }
  if (entry.keys.drift === keys.drift) {
    return 'same'
  }
  // A base that moves forward can land work but never unland it; removal re-reads anyway.
  if (entry.landed) {
    return 'landed'
  }
  // Re-proving an unlanded HEAD on every fetch only finds new landings sooner; a merged review or
  // coordinator merge still changes the review key at once, and removal re-reads anyway.
  const maxAgeMs = jitteredAgeMs(worktreeId, DRIFT_REREAD_MS, DRIFT_REREAD_JITTER_MS)
  return isWithinAge(entry.refsCheckedAt, now, maxAgeMs) ? 'recent' : 'drift'
}

function isWithinAge(checkedAt: number, now: number, maxAgeMs: number): boolean {
  const age = now - checkedAt
  // A clock set back would otherwise stretch the entry's life.
  return age >= 0 && age < maxAgeMs
}

function jitteredAgeMs(worktreeId: string, maxAgeMs: number, jitterMs: number): number {
  const bucket = createHash('sha1').update(worktreeId).digest().readUInt32BE(0)
  return maxAgeMs - (bucket % jitterMs)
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
