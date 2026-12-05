import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { findFirstIndexedWorktree } from '../../../lib/workspace/ownership/worktree-runtime-owner-index'
import { getTaskSourceCacheScope } from '../../../../../shared/work-items/task-source-context'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import { automationsPageLocationKey, isAutomationsHistoryEntry } from './automations-page-location'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

// Why: bound per-session history growth; 50 keeps goBack/goForward's linear scans cheap yet is never hit in normal use.
const MAX_HISTORY = 50

// Why: entries may be page sentinels, not just worktree IDs; names keep the "worktree" prefix for call-site stability.
const SIMPLE_VIEW_ENTRIES: readonly WorktreeNavHistorySimpleViewEntry[] = [
  'tasks',
  'automations',
  'artifacts',
  'skills'
]
import type {
  WorktreeNavHistoryEntry,
  WorktreeNavHistorySimpleViewEntry,
  WorktreeNavHistoryViewEntry
} from './workspace-navigation-history-entries'
export type {
  WorktreeNavHistorySimpleViewEntry,
  WorktreeNavHistoryAutomationsPageEntry,
  WorktreeNavHistoryEntry,
  WorktreeNavHistoryOfficeEntry,
  WorktreeNavHistoryTaskDetailEntry,
  WorktreeNavHistoryViewEntry
} from './workspace-navigation-history-entries'

export type WorktreeNavHistorySlice = {
  // Linear history, oldest -> newest.
  worktreeNavHistory: WorktreeNavHistoryEntry[]
  // Index into worktreeNavHistory pointing at the active entry; -1 means empty.
  worktreeNavHistoryIndex: number
  // Why: true during goBack/goForward so recordWorktreeVisit skips re-recording a history-driven navigation.
  isNavigatingHistory: boolean

  recordWorktreeVisit: (worktreeId: string) => void
  recordViewVisit: (entry: WorktreeNavHistoryViewEntry) => void
  goBackWorktree: () => void
  goForwardWorktree: () => void
}

type ActivateFn = (worktreeId: string) => unknown
type ViewActivateFn = (entry: WorktreeNavHistoryViewEntry) => void

// Why: injected via setWorktreeNavActivator to avoid an import cycle (activation imports the store).
let activator: ActivateFn | null = null
let viewActivator: ViewActivateFn | null = null

export function setWorktreeNavActivator(fn: ActivateFn | null): void {
  activator = fn
}

// Why: injected to avoid an import cycle — the UI slice already depends on this module.
export function setWorktreeNavViewActivator(fn: ViewActivateFn | null): void {
  viewActivator = fn
}

function isSimpleViewEntry(
  entry: WorktreeNavHistoryEntry
): entry is WorktreeNavHistorySimpleViewEntry {
  return (
    typeof entry === 'string' &&
    SIMPLE_VIEW_ENTRIES.includes(entry as WorktreeNavHistorySimpleViewEntry)
  )
}

// Why: view entries count as live unconditionally — findWorktreeById can't resolve page sentinels.
export function isViewEntry(entry: WorktreeNavHistoryEntry): entry is WorktreeNavHistoryViewEntry {
  return isSimpleViewEntry(entry) || typeof entry === 'object'
}

function isTaskStackEntry(entry: WorktreeNavHistoryEntry): boolean {
  return entry === 'tasks' || (typeof entry === 'object' && entry.kind === 'task-detail')
}

function getHistoryEntryKey(entry: WorktreeNavHistoryEntry): string {
  if (typeof entry === 'string') {
    return isSimpleViewEntry(entry) ? `view:${entry}` : `worktree:${entry}`
  }
  if (entry.kind === 'automations-page') {
    return `view:automations-page:${automationsPageLocationKey(entry.location)}`
  }
  if (entry.kind === 'office') {
    return `view:office:${entry.officeId}`
  }
  if (entry.source === 'github') {
    const sourceScope =
      entry.sourceContext?.provider === 'github'
        ? getTaskSourceCacheScope(entry.sourceContext)
        : 'legacy'
    return `view:task-detail:github:${sourceScope}:${entry.workItem.repoId}:${entry.workItem.type}:${entry.workItem.number}:${entry.initialTab ?? 'conversation'}`
  }
  if (entry.source === 'gitlab') {
    const sourceScope =
      entry.sourceContext?.provider === 'gitlab'
        ? getTaskSourceCacheScope(entry.sourceContext)
        : 'legacy'
    return `view:task-detail:gitlab:${sourceScope}:${entry.workItem.repoId}:${entry.workItem.type}:${entry.workItem.number}`
  }
  if (entry.source === 'jira') {
    const sourceScope =
      entry.sourceContext?.provider === 'jira'
        ? getTaskSourceCacheScope(entry.sourceContext)
        : 'legacy'
    return `view:task-detail:jira:${sourceScope}:${entry.issue.siteId ?? 'selected'}:${entry.issue.key}`
  }
  const sourceScope =
    entry.sourceContext?.provider === 'linear'
      ? getTaskSourceCacheScope(entry.sourceContext)
      : 'legacy'
  return `view:task-detail:linear:${sourceScope}:${entry.issue.workspaceId ?? 'selected'}:${entry.issue.id}`
}

type WorkspaceCatalog = Pick<AppState, 'folderWorkspaces' | 'worktreesByRepo'>

export function isLiveEntry(entry: WorktreeNavHistoryEntry, state: WorkspaceCatalog): boolean {
  if (isViewEntry(entry)) {
    return true
  }
  const workspaceScope = parseWorkspaceKey(entry)
  if (workspaceScope?.type === 'folder') {
    return selectFolderWorkspaces(state).some(
      (workspace) => workspace.id === workspaceScope.folderWorkspaceId
    )
  }
  return findFirstIndexedWorktree(selectWorktreesByRepo(state), entry) !== undefined
}

export function appendHistoryEntry(
  s: { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number },
  entry: WorktreeNavHistoryEntry
): { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number } {
  if (typeof entry === 'string' && isPersonWorkspaceKey(entry)) {
    return s
  }
  // Why: de-dup only against the current entry so A -> B -> A stays a valid stack.
  const current = s.worktreeNavHistory[s.worktreeNavHistoryIndex]
  if (current !== undefined && getHistoryEntryKey(current) === getHistoryEntryKey(entry)) {
    return s
  }

  // Truncate forward entries so appending starts a new branch.
  const truncated = s.worktreeNavHistory.slice(0, s.worktreeNavHistoryIndex + 1)
  truncated.push(entry)
  let nextIndex = s.worktreeNavHistoryIndex + 1

  // Why: shift index left by the eviction count so it still points at the just-appended entry.
  if (truncated.length > MAX_HISTORY) {
    const evict = truncated.length - MAX_HISTORY
    truncated.splice(0, evict)
    nextIndex = Math.max(0, nextIndex - evict)
  }

  return {
    worktreeNavHistory: truncated,
    worktreeNavHistoryIndex: nextIndex
  }
}

/** The most recent still-existing workspace at or before the current history entry, skipping pages. */
export function findLastVisitedLiveWorkspaceId(
  history: readonly WorktreeNavHistoryEntry[],
  index: number,
  catalog: WorkspaceCatalog
): string | null {
  for (let i = index; i >= 0; i--) {
    const entry = history[i]
    if (!isViewEntry(entry) && isLiveEntry(entry, catalog)) {
      return entry
    }
  }
  return null
}

export function findPrevLiveWorktreeHistoryIndex(state: AppState): number | null {
  for (let i = state.worktreeNavHistoryIndex - 1; i >= 0; i--) {
    if (isLiveEntry(state.worktreeNavHistory[i], state)) {
      return i
    }
  }
  return null
}

export function findPrevLiveNonTaskStackHistoryIndex(state: AppState): number | null {
  for (let i = state.worktreeNavHistoryIndex - 1; i >= 0; i--) {
    const entry = state.worktreeNavHistory[i]
    if (!isTaskStackEntry(entry) && isLiveEntry(entry, state)) {
      return i
    }
  }
  return null
}

export function findNextLiveWorktreeHistoryIndex(state: AppState): number | null {
  for (let i = state.worktreeNavHistoryIndex + 1; i < state.worktreeNavHistory.length; i++) {
    if (isLiveEntry(state.worktreeNavHistory[i], state)) {
      return i
    }
  }
  return null
}

/** Index to park on after closing `view`'s page: the nearest live prior entry, or the current index when there is none. */
type ClosablePage = WorktreeNavHistorySimpleViewEntry | 'office'

// Why: Automations records one entry per sub-page, Office one per office; closing leaves all of them behind.
function entryShowsPage(entry: WorktreeNavHistoryEntry | undefined, view: ClosablePage): boolean {
  return view === 'automations'
    ? isAutomationsHistoryEntry(entry)
    : view === 'office'
      ? typeof entry === 'object' && entry.kind === 'office'
      : entry === view
}

export function rewindHistoryIndexPastView(state: AppState, view: ClosablePage): number {
  if (!entryShowsPage(state.worktreeNavHistory[state.worktreeNavHistoryIndex], view)) {
    return state.worktreeNavHistoryIndex
  }
  for (let i = state.worktreeNavHistoryIndex - 1; i >= 0; i--) {
    const entry = state.worktreeNavHistory[i]
    if (!entryShowsPage(entry, view) && isLiveEntry(entry, state)) {
      return i
    }
  }
  return state.worktreeNavHistoryIndex
}

/**
 * Where closing a page lands in history: the entry before its run of entries, or, when the page
 * opened first, the first entry after it. The current index when no other entry is live.
 */
export function historyIndexLeavingView(state: AppState, view: ClosablePage): number {
  const index = state.worktreeNavHistoryIndex
  const before = rewindHistoryIndexPastView(state, view)
  if (before !== index || !entryShowsPage(state.worktreeNavHistory[index], view)) {
    return before
  }
  for (let i = index + 1; i < state.worktreeNavHistory.length; i++) {
    const entry = state.worktreeNavHistory[i]
    if (!entryShowsPage(entry, view) && isLiveEntry(entry, state)) {
      return i
    }
  }
  return index
}

export function canGoBackWorktreeHistory(state: AppState): boolean {
  return findPrevLiveWorktreeHistoryIndex(state) !== null
}

export function canGoForwardWorktreeHistory(state: AppState): boolean {
  return findNextLiveWorktreeHistoryIndex(state) !== null
}

export const createWorktreeNavHistorySlice: StateCreator<
  AppState,
  [],
  [],
  WorktreeNavHistorySlice
> = (set, get) => ({
  worktreeNavHistory: [],
  worktreeNavHistoryIndex: -1,
  isNavigatingHistory: false,

  recordWorktreeVisit: (worktreeId) => set((s) => appendHistoryEntry(s, worktreeId)),
  recordViewVisit: (entry) => set((s) => appendHistoryEntry(s, entry)),
  goBackWorktree: () => navigateToIndex(get, set, 'back'),
  goForwardWorktree: () => navigateToIndex(get, set, 'forward')
})

function navigateToIndex(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  direction: 'back' | 'forward'
): void {
  const state = get()
  const atBound =
    direction === 'back'
      ? state.worktreeNavHistoryIndex <= 0
      : state.worktreeNavHistoryIndex >= state.worktreeNavHistory.length - 1
  if (atBound) {
    return
  }
  const targetIndex =
    direction === 'back'
      ? findPrevLiveWorktreeHistoryIndex(state)
      : findNextLiveWorktreeHistoryIndex(state)
  if (targetIndex === null) {
    return
  }
  goToWorktreeHistoryIndex(get, set, targetIndex, direction)
}

/**
 * Shows the history entry at `targetIndex` and moves the cursor there, as Back/Forward do; false
 * when nothing could show it. A page closed through history uses this so its view and cursor agree.
 */
export function goToWorktreeHistoryIndex(
  get: () => AppState,
  set: (partial: Partial<AppState>) => void,
  targetIndex: number,
  direction: 'back' | 'forward' = 'back'
): boolean {
  const targetEntry = get().worktreeNavHistory[targetIndex]
  if (targetEntry === undefined) {
    return false
  }

  // Why: capture-and-restore (not force false) so re-entrant navigation doesn't clobber the flag.
  const prevNavigating = get().isNavigatingHistory
  set({ isNavigatingHistory: true } as Partial<AppState>)
  try {
    if (isViewEntry(targetEntry)) {
      if (!viewActivator) {
        // Why: warn (not a silent no-op) so a page-entry chord isn't a broken-looking no-op.
        console.warn(
          `go${direction === 'back' ? 'Back' : 'Forward'}Worktree: view activator not registered`
        )
        return false
      }
      // Why: use setActiveView (not open*Page) so replay doesn't mutate previousViewBefore* or fire page-open side effects.
      viewActivator(targetEntry)
      set({ worktreeNavHistoryIndex: targetIndex } as Partial<AppState>)
      return true
    }
    if (!activator) {
      // Why: warn (not a silent no-op) so a missing activator is diagnosable.
      console.warn(
        `go${direction === 'back' ? 'Back' : 'Forward'}Worktree called before worktree activator was registered`
      )
      return false
    }
    // Why: `false` is the activator's only failure signal — advance the index only on success.
    const result = activator(targetEntry)
    if (result === false) {
      return false
    }
    set({ worktreeNavHistoryIndex: targetIndex } as Partial<AppState>)
    return true
  } finally {
    set({ isNavigatingHistory: prevNavigating } as Partial<AppState>)
  }
}
