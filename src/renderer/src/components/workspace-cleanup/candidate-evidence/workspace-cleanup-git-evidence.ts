import {
  canQueueWorkspaceCleanupCandidate,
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

// Targeted scans also refresh open-pr and bot holds without forcing Git reads for those filters.
const EVIDENCE_REFRESHED_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  ...GIT_DERIVED_BLOCKERS,
  'open-pr',
  'bot-work-active',
  'bot-workspace-shared',
  'bot-storage-unverified'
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
    resolvedIdentities?: ReadonlySet<string>
    maxTargets?: number
  } = {}
): string[] {
  const resolvedWorktreeIds = options.resolvedWorktreeIds ?? new Set<string>()
  const resolvedIdentities = options.resolvedIdentities ?? new Set<string>()
  const max = options.maxTargets ?? WORKSPACE_CLEANUP_GIT_EVIDENCE_MAX_TARGETS
  const targets: string[] = []
  const seenWorktreeIds = new Set<string>()
  for (const candidate of candidates) {
    if (targets.length >= max) {
      break
    }
    const identity = getWorkspaceCleanupCandidateIdentity(candidate)
    // Non-queueable rows (main, folder, unreachable host) never produce Git evidence.
    if (
      canQueueWorkspaceCleanupCandidate(candidate) &&
      !hasWorkspaceCleanupGitEvidence(candidate) &&
      !resolvedWorktreeIds.has(candidate.worktreeId) &&
      !resolvedIdentities.has(identity) &&
      !seenWorktreeIds.has(candidate.worktreeId)
    ) {
      seenWorktreeIds.add(candidate.worktreeId)
      targets.push(candidate.worktreeId)
    }
  }
  return targets
}

export type QueuedWorkspaceCleanupGitEvidenceTarget = {
  worktreeId: string
  identities: string[]
}

/** Group unchecked queueable candidates by worktreeId alongside their host-qualified identities. */
export function buildQueuedWorkspaceCleanupGitEvidenceTargets(
  candidates: readonly WorkspaceCleanupCandidate[],
  options: {
    resolvedWorktreeIds?: ReadonlySet<string>
    resolvedIdentities?: ReadonlySet<string>
    maxTargets?: number
  } = {}
): QueuedWorkspaceCleanupGitEvidenceTarget[] {
  const targets = selectWorkspaceCleanupGitEvidenceTargets(candidates, options)
  if (targets.length === 0) {
    return []
  }
  const targetSet = new Set(targets)
  const resolvedIdentities = options.resolvedIdentities ?? new Set<string>()
  const identitiesByWorktreeId = new Map<string, string[]>()
  for (const candidate of candidates) {
    if (
      !targetSet.has(candidate.worktreeId) ||
      !canQueueWorkspaceCleanupCandidate(candidate) ||
      hasWorkspaceCleanupGitEvidence(candidate)
    ) {
      continue
    }
    const identity = getWorkspaceCleanupCandidateIdentity(candidate)
    if (resolvedIdentities.has(identity)) {
      continue
    }
    const list = identitiesByWorktreeId.get(candidate.worktreeId) ?? []
    list.push(identity)
    identitiesByWorktreeId.set(candidate.worktreeId, list)
  }
  return targets.map((worktreeId) => ({
    worktreeId,
    identities: identitiesByWorktreeId.get(worktreeId) ?? []
  }))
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
