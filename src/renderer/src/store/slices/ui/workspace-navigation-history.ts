import { previewWorkspaceHistory } from './app-rail-preview-history'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { JiraIssue } from '../../../../../shared/jira/jira-types'
import type { LinearIssue } from '../../../../../shared/linear/issue-types'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  automationsPageLocationKey,
  isAutomationsHistoryEntry,
  type AutomationsPageLocation
} from './automations-page-location'
import type { WindowOwnershipSnapshot as OwnershipSnap } from '../../../../../shared/window-ownership/window-claims'
import { isLiveWorkspaceHistoryEntry } from './workspace-navigation-live-entry'

// Why: bound per-session history growth; 50 keeps goBack/goForward's linear scans cheap yet is never hit in normal use.
export const MAX_WORKSPACE_HISTORY = 50

// Why: entries may be page sentinels, not just worktree IDs; names keep the "worktree" prefix for call-site stability.
export type WorktreeNavHistorySimpleViewEntry = 'tasks' | 'automations' | 'artifacts' | 'skills'
const SIMPLE_VIEW_ENTRIES: readonly WorktreeNavHistorySimpleViewEntry[] = [
  'tasks',
  'automations',
  'artifacts',
  'skills'
]
export type WorktreeNavHistoryTaskDetailEntry =
  | {
      kind: 'task-detail'
      source: 'github'
      workItem: GitHubWorkItem
      sourceContext?: TaskSourceContext | null
      initialTab?: 'conversation' | 'checks' | 'files'
    }
  | {
      kind: 'task-detail'
      source: 'linear'
      issue: LinearIssue
      sourceContext?: TaskSourceContext | null
    }
  | {
      kind: 'task-detail'
      source: 'gitlab'
      workItem: GitLabWorkItem
      sourceContext?: TaskSourceContext | null
    }
  | {
      kind: 'task-detail'
      source: 'jira'
      issue: JiraIssue
      sourceContext?: TaskSourceContext | null
    }
/** One Automations sub-page, so titlebar Back steps through them like any other page. */
export type WorktreeNavHistoryAutomationsPageEntry = {
  kind: 'automations-page'
  location: AutomationsPageLocation
}
export type WorktreeNavHistoryViewEntry =
  | WorktreeNavHistorySimpleViewEntry
  | WorktreeNavHistoryTaskDetailEntry
  | WorktreeNavHistoryAutomationsPageEntry
export type WorktreeNavHistoryEntry = (string & {}) | WorktreeNavHistoryViewEntry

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

export function getHistoryEntryKey(entry: WorktreeNavHistoryEntry): string {
  if (typeof entry === 'string') {
    return isSimpleViewEntry(entry) ? `view:${entry}` : `worktree:${entry}`
  }
  if (entry.kind === 'automations-page') {
    return `view:automations-page:${automationsPageLocationKey(entry.location)}`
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

export function isLiveEntry(
  entry: WorktreeNavHistoryEntry,
  state: WorkspaceCatalog & Partial<Pick<AppState, 'settings'>>,
  snap?: OwnershipSnap
): boolean {
  if (entry === 'skills') {
    return state.settings?.skillsPageAvailable === true
  }
  return isViewEntry(entry) || isLiveWorkspaceHistoryEntry(entry, state, snap)
}

// A duplicate returns the whole state, which would overwrite the activation's other changes.
export function appendWorkspaceVisit(state: AppState, id: string): Partial<AppState> | null {
  const next = appendHistoryEntry(state, id)
  const preview = state.appRailPreview && previewWorkspaceHistory(state, id, appendHistoryEntry)
  const patch = next === state ? null : next
  return preview?.appRailPreview ? { ...patch, ...preview } : patch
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
  const end = s.worktreeNavHistoryIndex + 1
  const worktreeNavHistory = s.worktreeNavHistory.slice(
    Math.max(0, end + 1 - MAX_WORKSPACE_HISTORY),
    end
  )
  worktreeNavHistory.push(entry)
  return { worktreeNavHistory, worktreeNavHistoryIndex: worktreeNavHistory.length - 1 }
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

// Why: skipping a removed entry between two visits of the same workspace must not land on the current one.
function findLiveDistinctIndex(state: AppState, step: -1 | 1, snap?: OwnershipSnap): number | null {
  const { worktreeNavHistory: history, worktreeNavHistoryIndex: at } = state
  const key = history[at] === undefined ? null : getHistoryEntryKey(history[at])
  for (let i = at + step; history[i] !== undefined; i += step) {
    if (isLiveEntry(history[i], state, snap) && getHistoryEntryKey(history[i]) !== key) {
      return i
    }
  }
  return null
}

export function findPrevLiveWorktreeHistoryIndex(
  state: AppState,
  snap?: OwnershipSnap
): number | null {
  return findLiveDistinctIndex(state, -1, snap)
}

export function findPrevLiveNonTaskStackHistoryIndex(
  state: AppState,
  snap?: OwnershipSnap
): number | null {
  for (let i = state.worktreeNavHistoryIndex - 1; i >= 0; i--) {
    const entry = state.worktreeNavHistory[i]
    if (!isTaskStackEntry(entry) && isLiveEntry(entry, state, snap)) {
      return i
    }
  }
  return null
}

export function findNextLiveWorktreeHistoryIndex(
  state: AppState,
  snap?: OwnershipSnap
): number | null {
  return findLiveDistinctIndex(state, 1, snap)
}

/** Index to park on after closing `view`'s page: the nearest live prior entry, or the current index when there is none. */
export function rewindHistoryIndexPastView(
  state: AppState,
  view: WorktreeNavHistorySimpleViewEntry
): number {
  // Why: Automations records one entry per sub-page; closing the page leaves all of them behind.
  const isView = (entry?: WorktreeNavHistoryEntry): boolean =>
    view === 'automations' ? isAutomationsHistoryEntry(entry) : entry === view
  if (!isView(state.worktreeNavHistory[state.worktreeNavHistoryIndex])) {
    return state.worktreeNavHistoryIndex
  }
  for (let i = state.worktreeNavHistoryIndex - 1; i >= 0; i--) {
    const entry = state.worktreeNavHistory[i]
    if (!isView(entry) && isLiveEntry(entry, state)) {
      return i
    }
  }
  return state.worktreeNavHistoryIndex
}

export function canGoBackWorktreeHistory(state: AppState, snap?: OwnershipSnap): boolean {
  return findPrevLiveWorktreeHistoryIndex(state, snap) !== null
}

export function canGoForwardWorktreeHistory(state: AppState, snap?: OwnershipSnap): boolean {
  return findNextLiveWorktreeHistoryIndex(state, snap) !== null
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

  recordWorktreeVisit: (id) => set((s) => appendWorkspaceVisit(s, id) ?? s),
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
  const targetEntry = state.worktreeNavHistory[targetIndex]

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
        return
      }
      // Why: use setActiveView (not open*Page) so replay doesn't mutate previousViewBefore* or fire page-open side effects.
      viewActivator(targetEntry)
      set({ worktreeNavHistoryIndex: targetIndex })
    } else {
      if (!activator) {
        // Why: warn (not a silent no-op) so a missing activator is diagnosable.
        console.warn(
          `go${direction === 'back' ? 'Back' : 'Forward'}Worktree called before worktree activator was registered`
        )
        return
      }
      // Why: `false` is the activator's only failure signal — advance the index only on success.
      if (activator(targetEntry) !== false) {
        const preview = previewWorkspaceHistory(get(), targetEntry, direction, targetIndex)
        set({ worktreeNavHistoryIndex: targetIndex, ...preview })
      }
    }
  } finally {
    set({ isNavigatingHistory: prevNavigating } as Partial<AppState>)
  }
}
