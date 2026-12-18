import type {
  WorktreeNavHistoryEntry,
  WorktreeNavHistorySimpleViewEntry,
  WorktreeNavHistoryViewEntry
} from './workspace-navigation-entries'
export type {
  WorktreeNavHistoryEntry,
  WorktreeNavHistoryViewEntry,
  WorktreeNavHistorySimpleViewEntry,
  WorktreeNavHistoryTaskDetailEntry,
  WorktreeNavHistoryAutomationsPageEntry
} from './workspace-navigation-entries'
import { sameWorkspaceAuthority } from '@/lib/workspace/ownership/workspace-catalog-authority'
import { navigateHistoryStep } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { getWorktreeIdFromVisitKey } from '@/lib/workspace/activation/worktree-visit-recency'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { applyWorktreeNavViewEntry } from '@/lib/workspace/activation/worktree-nav-view-history-replay'
import { previewWorkspaceHistory } from './app-rail-preview-history'
import type { StateCreator, StoreApi } from 'zustand'
import type { AppState } from '../../types'
import { getTaskSourceCacheScope } from '../../../../../shared/work-items/task-source-context'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import { automationsPageLocationKey, isAutomationsHistoryEntry } from './automations-page-location'
import type { WindowOwnershipSnapshot as OwnershipSnap } from '../../../../../shared/window-ownership/window-claims'
import {
  resolveWorkspaceHistoryEntry,
  workspaceVisitKey,
  type WorkspaceCatalog
} from './workspace-navigation-live-entry'

// Why: bound per-session history growth; 50 keeps goBack/goForward's linear scans cheap yet is never hit in normal use.
export const MAX_WORKSPACE_HISTORY = 50

// Why: entries may be page sentinels, not just worktree IDs; names keep the "worktree" prefix for call-site stability.
const SIMPLE_VIEW_ENTRIES: readonly WorktreeNavHistorySimpleViewEntry[] = [
  'tasks',
  'automations',
  'artifacts',
  'skills'
]
export type WorktreeNavHistorySlice = {
  // Workspace visit keys (bare IDs in older entries) and pages, oldest first.
  worktreeNavHistory: WorktreeNavHistoryEntry[]
  // Index into worktreeNavHistory pointing at the active entry; -1 means empty.
  worktreeNavHistoryIndex: number
  // Why: true during goBack/goForward so recordWorktreeVisit skips re-recording a history-driven navigation.
  isNavigatingHistory: boolean

  recordWorktreeVisit: (worktreeId: string, hostId?: ExecutionHostId) => void
  recordViewVisit: (entry: WorktreeNavHistoryViewEntry) => void
  goBackWorktree: (signal?: AbortSignal) => void
  goForwardWorktree: (signal?: AbortSignal) => void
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

export function isLiveEntry(
  entry: WorktreeNavHistoryEntry,
  state: WorkspaceCatalog,
  snap?: OwnershipSnap
): boolean {
  return isViewEntry(entry) || !!resolveWorkspaceHistoryEntry(entry, state, snap)
}

// A duplicate returns the whole state, which would overwrite the activation's other changes.
export function appendWorkspaceVisit(
  state: AppState,
  id: string,
  hostId?: ExecutionHostId | null
): Partial<AppState> | null {
  const entry = workspaceVisitKey(state, id, hostId)
  const next = appendHistoryEntry(state, entry)
  const preview = state.appRailPreview && previewWorkspaceHistory(state, entry, appendHistoryEntry)
  const patch = next === state ? null : next
  return preview?.appRailPreview ? { ...patch, ...preview } : patch
}

export function appendHistoryEntry(
  s: { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number },
  entry: WorktreeNavHistoryEntry
): { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number } {
  if (typeof entry === 'string' && isPersonWorkspaceKey(getWorktreeIdFromVisitKey(entry))) {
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
export function findLastVisitedLiveWorkspaceEntry(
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

export function findPrevLiveWorktreeHistoryIndex(
  state: AppState,
  snap?: OwnershipSnap,
  fromIndex = state.worktreeNavHistoryIndex
): number | null {
  for (let i = fromIndex - 1; i >= 0; i--) {
    if (isLiveEntry(state.worktreeNavHistory[i], state, snap)) {
      return i
    }
  }
  return null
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
  snap?: OwnershipSnap,
  fromIndex = state.worktreeNavHistoryIndex
): number | null {
  for (let i = fromIndex + 1; i < state.worktreeNavHistory.length; i++) {
    if (isLiveEntry(state.worktreeNavHistory[i], state, snap)) {
      return i
    }
  }
  return null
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

  recordWorktreeVisit: (id, hostId) =>
    set((s) => {
      const host = hostId ?? (s.activeWorktreeId === id ? s.activeWorkspaceExecutionHostId : null)
      return appendWorkspaceVisit(s, id, host) ?? s
    }),
  recordViewVisit: (entry) => set((s) => appendHistoryEntry(s, entry)),
  goBackWorktree: (signal) => navigateToIndex(get, set, 'back', signal),
  goForwardWorktree: (signal) => navigateToIndex(get, set, 'forward', signal)
})

function navigateToIndex(
  get: () => AppState,
  set: StoreApi<AppState>['setState'],
  direction: 'back' | 'forward',
  signal?: AbortSignal
): void {
  // Each press keeps its original catalog, but advances from the last committed index.
  const scheduled = get()
  const findIndex =
    direction === 'back' ? findPrevLiveWorktreeHistoryIndex : findNextLiveWorktreeHistoryIndex
  const resolve = () => {
    const index = findIndex(scheduled, undefined, get().worktreeNavHistoryIndex)
    if (index === null) {
      return
    }
    const entry = scheduled.worktreeNavHistory[index]
    if (isViewEntry(entry)) {
      return { index, view: entry }
    }
    const target = resolveWorkspaceHistoryEntry(entry, scheduled)
    const current = resolveWorkspaceHistoryEntry(entry, get())
    return target && current?.hostId === target.hostId && sameWorkspaceAuthority(target, current)
      ? { index, target, entry }
      : undefined
  }
  navigateHistoryStep(
    (activation): 'needs-activation' | void => {
      const destination = resolve()
      if (!destination) {
        return
      }
      const { index, view, target } = destination
      if (target && !activation) {
        return 'needs-activation'
      }
      const { isNavigatingHistory } = get()
      set({ isNavigatingHistory: true })
      try {
        if (view) {
          applyWorktreeNavViewEntry(view, get, set)
          set({ worktreeNavHistoryIndex: index })
        } else if (
          activation &&
          activation.activateAndRevealWorkspace(target.id, {
            navigationIntent: 'user-open',
            executionHostId: target.hostId
          }) !== false
        ) {
          const preview = previewWorkspaceHistory(get(), destination.entry, direction, index)
          set({ worktreeNavHistoryIndex: index, ...preview })
        }
      } finally {
        set({ isNavigatingHistory })
      }
    },
    signal,
    () => !!resolve()
  )
}
