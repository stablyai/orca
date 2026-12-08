import {
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupReason,
  WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT as WORKSPACE_CLEANUP_GIT_EVIDENCE_MAX_TARGETS
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import type {
  WorkspaceCleanupFilterState,
  WorkspaceCleanupSortField,
  WorkspaceCleanupSortState
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-filter-model'

/** Broad scans may defer Git reads; resolve unknown rows on demand before trusting Git-based filtering or sorting. */
export function hasWorkspaceCleanupGitEvidence(candidate: WorkspaceCleanupCandidate): boolean {
  return candidate.git.checkedAt !== null
}

const GIT_SORT_FIELDS: ReadonlySet<WorkspaceCleanupSortField> = new Set(['git', 'ahead', 'behind'])

const GIT_DERIVED_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'dirty-files',
  'ignored-files',
  'unpushed-commits',
  'git-status-error',
  'unknown-base'
])

// Targeted scans also refresh open-pr from the latest PR cache without forcing Git reads for the open-pr filter.
const EVIDENCE_REFRESHED_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  ...GIT_DERIVED_BLOCKERS,
  'open-pr'
])

const GIT_DERIVED_REASONS: ReadonlySet<WorkspaceCleanupReason> = new Set([
  'bot-workspace',
  'merged',
  'unchanged',
  'orchestration-worker'
])

export function needsWorkspaceCleanupGitEvidence(
  filters: WorkspaceCleanupFilterState,
  sort: WorkspaceCleanupSortState
): boolean {
  return (
    filters.git.states.length > 0 ||
    filters.git.minAhead !== null ||
    filters.git.minBehind !== null ||
    filters.safety.blockers.some((blocker) => GIT_DERIVED_BLOCKERS.has(blocker)) ||
    GIT_SORT_FIELDS.has(sort.field)
  )
}

/** Cap missing-evidence IDs in list order so visible rows resolve first. */
export function selectWorkspaceCleanupGitEvidenceTargets(
  candidates: readonly WorkspaceCleanupCandidate[],
  options: {
    resolvedWorktreeIds?: ReadonlySet<string>
    maxTargets?: number
  } = {}
): string[] {
  const resolved = options.resolvedWorktreeIds ?? new Set<string>()
  const max = options.maxTargets ?? WORKSPACE_CLEANUP_GIT_EVIDENCE_MAX_TARGETS
  const targets: string[] = []
  for (const candidate of candidates) {
    if (targets.length >= max) {
      break
    }
    // An unreachable host has no evidence to give until a fresh scan reaches it.
    if (
      !hasWorkspaceCleanupGitEvidence(candidate) &&
      !resolved.has(candidate.worktreeId) &&
      !candidate.blockers.includes('ssh-disconnected')
    ) {
      targets.push(candidate.worktreeId)
    }
  }
  return targets
}

// A merged row is rebuilt only when its evidence entry changes. Fresh objects for every
// evidenced row on each publish would defeat the downstream facet and row memo caches, making
// each streamed batch cost O(rows with evidence).
const mergedEvidenceCache = new WeakMap<
  WorkspaceCleanupCandidate,
  { evidence: WorkspaceCleanupCandidate; merged: WorkspaceCleanupCandidate }
>()

/** Targeted evidence overrides broad-scan unknowns by host-qualified identity, never another host’s same-ID row (STA-4343). */
export function applyWorkspaceCleanupGitEvidence(
  candidates: readonly WorkspaceCleanupCandidate[],
  evidenceByIdentity: ReadonlyMap<string, WorkspaceCleanupCandidate>
): readonly WorkspaceCleanupCandidate[] {
  if (evidenceByIdentity.size === 0) {
    return candidates
  }
  return candidates.map((candidate) => {
    const evidence = evidenceByIdentity.get(getWorkspaceCleanupCandidateIdentity(candidate))
    if (
      evidence === undefined ||
      (candidate.git.checkedAt !== null &&
        candidate.git.checkedAt >= (evidence.git.checkedAt ?? Number.NEGATIVE_INFINITY))
    ) {
      return candidate
    }
    const cached = mergedEvidenceCache.get(candidate)
    if (cached !== undefined && cached.evidence === evidence) {
      return cached.merged
    }
    const merged: WorkspaceCleanupCandidate = {
      ...candidate,
      reasons: [
        ...candidate.reasons.filter((reason) => !GIT_DERIVED_REASONS.has(reason)),
        ...evidence.reasons.filter((reason) => GIT_DERIVED_REASONS.has(reason))
      ],
      blockers: [
        ...candidate.blockers.filter((blocker) => !EVIDENCE_REFRESHED_BLOCKERS.has(blocker)),
        ...evidence.blockers.filter((blocker) => EVIDENCE_REFRESHED_BLOCKERS.has(blocker))
      ],
      git: evidence.git
    }
    mergedEvidenceCache.set(candidate, { evidence, merged })
    return merged
  })
}
