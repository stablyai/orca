import {
  canQueueWorkspaceCleanupCandidate,
  getWorkspaceCleanupMergeReasons,
  WORKSPACE_CLEANUP_IDLE_MS,
  type WorkspaceCleanupCandidate
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { getWorkspaceCleanupGitState } from '../candidate-evidence/workspace-cleanup-git-state'

export const WORKSPACE_CLEANUP_PRESETS = ['all', 'merged', 'idle', 'clean', 'changed'] as const
export type WorkspaceCleanupPreset = (typeof WORKSPACE_CLEANUP_PRESETS)[number]
export type WorkspaceCleanupPresetCounts = Record<WorkspaceCleanupPreset, number>

export type WorkspaceCleanupPickRow = {
  candidate: WorkspaceCleanupCandidate
  identity: string
  /** Lowercased name, project and branch. */
  searchText: string
  /** Presets the row belongs to; `all` is always present. */
  presets: ReadonlySet<WorkspaceCleanupPreset>
  /** The one tag the row shows: unsaved files, then merged, idle, no changes. */
  reason: Exclude<WorkspaceCleanupPreset, 'all'> | null
}

const REASON_PRIORITY = ['changed', 'merged', 'idle', 'clean'] as const

/** Deletable rows only, oldest activity first; unknown activity sorts last. */
export function buildWorkspaceCleanupPickRows(
  candidates: readonly WorkspaceCleanupCandidate[],
  now: number
): WorkspaceCleanupPickRow[] {
  const rows: WorkspaceCleanupPickRow[] = []
  for (const candidate of candidates) {
    if (!canQueueWorkspaceCleanupCandidate(candidate)) {
      continue
    }
    const git = getWorkspaceCleanupGitState(candidate)
    const ignoredFiles = candidate.blockers.includes('ignored-files')
    const presets = new Set<WorkspaceCleanupPreset>(['all'])
    if (git === 'dirty' || git === 'unpushed' || ignoredFiles) {
      presets.add('changed')
    } else if (git === 'clean') {
      presets.add('clean')
    }
    if (getWorkspaceCleanupMergeReasons(candidate.git.merge).includes('merged')) {
      presets.add('merged')
    }
    if (
      candidate.lastActivityAt > 0 &&
      now - candidate.lastActivityAt >= WORKSPACE_CLEANUP_IDLE_MS
    ) {
      presets.add('idle')
    }
    rows.push({
      candidate,
      identity: getWorkspaceCleanupCandidateIdentity(candidate),
      searchText:
        `${candidate.displayName} ${candidate.repoName} ${candidate.branch}`.toLowerCase(),
      presets,
      reason: REASON_PRIORITY.find((preset) => presets.has(preset)) ?? null
    })
  }
  const age = (row: WorkspaceCleanupPickRow): number => row.candidate.lastActivityAt || Infinity
  return rows.sort((left, right) => age(left) - age(right))
}

/** One pass: every chip count uses the same search as the list, so a chip's count is its row count. */
export function queryWorkspaceCleanupPickRows(
  rows: readonly WorkspaceCleanupPickRow[],
  query: string,
  preset: WorkspaceCleanupPreset,
  newestFirst: boolean
): { shown: WorkspaceCleanupPickRow[]; counts: WorkspaceCleanupPresetCounts } {
  const counts: WorkspaceCleanupPresetCounts = { all: 0, merged: 0, idle: 0, clean: 0, changed: 0 }
  const needle = query.trim().toLowerCase()
  const shown: WorkspaceCleanupPickRow[] = []
  for (const row of rows) {
    if (needle && !row.searchText.includes(needle)) {
      continue
    }
    for (const member of row.presets) {
      counts[member] += 1
    }
    if (row.presets.has(preset)) {
      shown.push(row)
    }
  }
  return { shown: newestFirst ? shown.toReversed() : shown, counts }
}
