import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  canQueueWorkspaceCleanupCandidate,
  getKnownWorkspaceCleanupActivityAt,
  getWorkspaceCleanupMergeReasons,
  WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS,
  WORKSPACE_CLEANUP_IDLE_MS,
  type WorkspaceCleanupBlocker,
  type WorkspaceCleanupCandidate
} from '#shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '#shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { getWorkspaceCleanupGitState } from '../candidate-evidence/workspace-cleanup-git-state'

export const WORKSPACE_CLEANUP_PRESETS = ['all', 'merged', 'idle', 'clean', 'changed'] as const
export type WorkspaceCleanupPreset = (typeof WORKSPACE_CLEANUP_PRESETS)[number]
type WorkspaceCleanupPresetCounts = Record<WorkspaceCleanupPreset, number>
const SEARCH_WORD_SEPARATOR = /\s+/

export type WorkspaceCleanupPickRow = {
  candidate: WorkspaceCleanupCandidate
  identity: string
  /** Folded name, project and branch. */
  searchText: string
  /** Presets the row belongs to; `all` is always present. */
  presets: ReadonlySet<WorkspaceCleanupPreset>
  /** The one tag the row shows: unsaved files, then merged, idle, no changes. */
  reason: Exclude<WorkspaceCleanupPreset, 'all'> | null
  /** Listed but never selectable: a Git-locked worktree, or a stopped WSL distro's last-known row. */
  locked: boolean
}

const REASON_PRIORITY = ['changed', 'merged', 'idle', 'clean'] as const

// Holds the user can clear, so the row stays listed to name them.
const LISTED_LOCK_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'wsl-stopped',
  'locked-by-git'
])

function isQueueableWithoutListedLocks(candidate: WorkspaceCleanupCandidate): boolean {
  return canQueueWorkspaceCleanupCandidate({
    blockers: candidate.blockers.filter((blocker) => !LISTED_LOCK_BLOCKERS.has(blocker))
  })
}

/** Deletable rows, plus Git-locked and stopped-distro rows locked; oldest activity first, unknown last. */
export function buildWorkspaceCleanupPickRows(
  candidates: readonly WorkspaceCleanupCandidate[],
  now: number
): WorkspaceCleanupPickRow[] {
  const rows: WorkspaceCleanupPickRow[] = []
  for (const candidate of candidates) {
    const listed = {
      candidate,
      identity: getWorkspaceCleanupCandidateIdentity(candidate),
      searchText: foldSearchText(
        `${candidate.displayName} ${candidate.repoName} ${candidate.branch}`
      )
    }
    if (!canQueueWorkspaceCleanupCandidate(candidate)) {
      // Not deletable now, so it shows under All only; a main checkout or folder stays unlisted.
      if (isQueueableWithoutListedLocks(candidate)) {
        rows.push({ ...listed, presets: new Set(['all']), reason: null, locked: true })
      }
      continue
    }
    const git = getWorkspaceCleanupGitState(candidate)
    // Why: an unsaved editor draft is lost on delete even when git is clean.
    const localOnly =
      candidate.blockers.includes('ignored-files') ||
      candidate.blockers.includes('dirty-editor-buffer')
    const presets = new Set<WorkspaceCleanupPreset>(['all'])
    if (git === 'dirty' || git === 'unpushed' || localOnly) {
      presets.add('changed')
    } else if (git === 'clean') {
      presets.add('clean')
    }
    if (getWorkspaceCleanupMergeReasons(candidate.git.merge).includes('merged')) {
      presets.add('merged')
    }
    const activityAt = getKnownWorkspaceCleanupActivityAt(candidate)
    if (activityAt > 0 && now - activityAt >= WORKSPACE_CLEANUP_IDLE_MS) {
      presets.add('idle')
    }
    rows.push({
      ...listed,
      presets,
      reason: REASON_PRIORITY.find((preset) => presets.has(preset)) ?? null,
      locked: false
    })
  }
  const age = (row: WorkspaceCleanupPickRow): number =>
    getKnownWorkspaceCleanupActivityAt(row.candidate) || Infinity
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
  // Why per word: the searched fields have a fixed order, and a person may type them in any other.
  const words = foldSearchText(query.trim()).split(SEARCH_WORD_SEPARATOR).map(toComposedSearchQuery)
  const shown: WorkspaceCleanupPickRow[] = []
  for (const row of rows) {
    if (!words.every((word) => includesComposedSearchText(row.searchText, word))) {
      continue
    }
    for (const member of row.presets) {
      counts[member] += 1
    }
    if (row.presets.has(preset)) {
      shown.push(row)
    }
  }
  if (!newestFirst) {
    return { shown, counts }
  }
  // Unknown activity sorts last in both directions.
  const known = shown.filter((row) => getKnownWorkspaceCleanupActivityAt(row.candidate))
  return { shown: [...known.toReversed(), ...shown.slice(known.length)], counts }
}

/** Ignored and bot-held rows stay individually removable, but select-all never sweeps them. */
export function isWorkspaceCleanupBulkExcluded(
  candidate: Pick<WorkspaceCleanupCandidate, 'blockers'>
): boolean {
  return candidate.blockers.some((blocker) => WORKSPACE_CLEANUP_BULK_SELECT_EXCLUSIONS.has(blocker))
}

/** Header checkbox: a full box, or one with nothing left to add, clears what is shown. */
export function toggleWorkspaceCleanupShownSelection(
  selected: ReadonlySet<string>,
  shown: readonly string[],
  bulk: readonly string[]
): Set<string> {
  const next = new Set(selected)
  if (bulk.every((identity) => selected.has(identity))) {
    shown.forEach((identity) => next.delete(identity))
  } else {
    bulk.forEach((identity) => next.add(identity))
  }
  return next
}

/**
 * Drops ticks that are no longer safe to hold: rows that are gone, undeletable or being deleted,
 * and Select-all picks that later gained a hold. Rows hidden by a preset or search are kept.
 */
export function pruneWorkspaceCleanupSelection(
  selected: ReadonlySet<string>,
  candidates: readonly WorkspaceCleanupCandidate[],
  options: {
    /** While a scan streams, an absent row may simply not have arrived yet. */
    loading: boolean
    bulkPicked: ReadonlySet<string>
    isBusy: (identity: string) => boolean
  }
): Set<string> {
  const live = new Map(
    candidates.map((candidate) => [getWorkspaceCleanupCandidateIdentity(candidate), candidate])
  )
  const next = new Set<string>()
  for (const identity of selected) {
    const candidate = live.get(identity)
    const keep = candidate
      ? canQueueWorkspaceCleanupCandidate(candidate) &&
        !options.isBusy(identity) &&
        !(options.bulkPicked.has(identity) && isWorkspaceCleanupBulkExcluded(candidate))
      : options.loading
    if (keep) {
      next.add(identity)
    }
  }
  return next
}

/** Confirmation rows re-resolved against live rows and the live selection, so a pick that turned unsafe never reaches a delete. */
export function getLiveWorkspaceCleanupConfirmCandidates(
  confirmCandidates: readonly WorkspaceCleanupCandidate[],
  candidates: readonly WorkspaceCleanupCandidate[],
  liveSelection: ReadonlySet<string>
): WorkspaceCleanupCandidate[] {
  const confirmIds = new Set(confirmCandidates.map(getWorkspaceCleanupCandidateIdentity))
  return candidates.filter((candidate) => {
    const identity = getWorkspaceCleanupCandidateIdentity(candidate)
    return confirmIds.has(identity) && liveSelection.has(identity)
  })
}
