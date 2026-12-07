import { createHash } from 'node:crypto'
import { isWorkspaceCleanupHeadLanded } from '../../../shared/workspace-cleanup/workspace-cleanup'
import type {
  WorkspaceCleanupLocalGitEvidence,
  WorkspaceCleanupRefGitEvidence
} from './workspace-cleanup-git-evidence'
import type { WorkspaceCleanupEvidenceKeys } from './workspace-cleanup-git-evidence-keys'
import type { WorkspaceCleanupGitEvidenceEntry } from './workspace-cleanup-git-evidence-snapshot'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
// Stagger the daily re-read across runs instead of one long pass.
const MAX_AGE_JITTER_MS = 6 * HOUR_MS
// The base moves on nearly every fetch; an unlanded row re-proves landing every few hours, not every run.
const DRIFT_REREAD_MS = 6 * HOUR_MS
const DRIFT_REREAD_JITTER_MS = 2 * HOUR_MS

/** Why a row's local half is read fresh; null when the saved half still holds. */
export type WorkspaceCleanupLocalMiss = 'no_keys' | 'no_entry' | 'changed' | 'expired'
/** Why a row's ref half is reused or read fresh; `'local'` when its local half was read fresh. */
export type WorkspaceCleanupRefsOutcome =
  | 'same'
  | 'landed'
  | 'recent'
  | 'review'
  | 'remotes'
  | 'drift'
  | 'local'
export const REUSABLE_WORKSPACE_CLEANUP_REFS: ReadonlySet<WorkspaceCleanupRefsOutcome> = new Set([
  'same',
  'landed',
  'recent'
])

export function workspaceCleanupLocalMiss(
  keys: WorkspaceCleanupEvidenceKeys | null,
  entry: WorkspaceCleanupGitEvidenceEntry | undefined,
  worktreeId: string,
  now: number
): WorkspaceCleanupLocalMiss | null {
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

export function workspaceCleanupRefsOutcome(
  entry: WorkspaceCleanupGitEvidenceEntry,
  keys: WorkspaceCleanupEvidenceKeys,
  worktreeId: string,
  now: number
): WorkspaceCleanupRefsOutcome {
  if (entry.keys.review !== keys.review) {
    return 'review'
  }
  const remotesMoved = entry.readRemotes && entry.keys.remotes !== keys.remotes
  if (entry.keys.drift === keys.drift && !remotesMoved) {
    return 'same'
  }
  // A base that moves forward can land work but never unland it; removal re-reads anyway.
  if (entry.landed) {
    return 'landed'
  }
  // A pruned remote ref can leave pushed commits unpushed, and the old answer would not protect them.
  if (remotesMoved && entry.refs.unpushed === null) {
    return 'remotes'
  }
  // Otherwise drift can only land HEAD or push its commits, which frees a row: re-proving it on every
  // fetch only finds that sooner. A merged review or coordinator merge changes the review key at once.
  const maxAgeMs = jitteredAgeMs(worktreeId, DRIFT_REREAD_MS, DRIFT_REREAD_JITTER_MS)
  return isWithinAge(entry.refsCheckedAt, now, maxAgeMs) ? 'recent' : 'drift'
}

/** Mirrors the ref read: only a clean, unlanded HEAD with nothing ahead of its upstream asks the remotes. */
export function workspaceCleanupRefsReadRemotes(
  local: WorkspaceCleanupLocalGitEvidence,
  refs: WorkspaceCleanupRefGitEvidence
): boolean {
  return (
    !isWorkspaceCleanupHeadLanded(refs.merge) &&
    local.clean &&
    !(local.upstreamAhead !== null && local.upstreamAhead > 0)
  )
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
