import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { findFirstIndexedWorktree } from '../../../lib/workspace/ownership/worktree-runtime-owner-index'
import { getTaskSourceCacheScope } from '../../../../../shared/work-items/task-source-context'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  automationsPageLocationKey,
  isAutomationsHistoryEntry,
  type AutomationsPageLocation
} from './automations-page-location'
import type { WorktreeNavHistoryTaskDetailEntry } from './task-detail-history-entry'
import { leaveSettingsThen } from '../../../components/settings/page/settings-leave-guard'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

// Why: bound per-session history growth; 50 keeps goBack/goForward's linear scans cheap yet is never hit in normal use.
const MAX_HISTORY = 50

// Why: entries may be page sentinels, not just worktree IDs; names keep the "worktree" prefix for call-site stability.
export type WorktreeNavHistorySimpleViewEntry = 'tasks' | 'automations' | 'artifacts' | 'skills'
const SIMPLE_VIEW_ENTRIES: readonly WorktreeNavHistorySimpleViewEntry[] = [
  'tasks',
  'automations',
  'artifacts',
  'skills'
]
/** One Automations sub-page, so titlebar Back steps through them like any other page. */
export type WorktreeNavHistoryAutomationsPageEntry = {
  kind: 'automations-page'
  location: AutomationsPageLocation
}
export type WorktreeNavHistoryViewEntry =
  | WorktreeNavHistorySimpleViewEntry
  | WorktreeNavHistoryTaskDetailEntry
  | WorktreeNavHistoryAutomationsPageEntry
  /** One Settings pane, so Back steps through panes and then out of Settings. */
  | { kind: 'settings'; sectionId: string }
export type WorktreeNavHistoryEntry =
  | (string & {})
  | WorktreeNavHistoryViewEntry
  /** A workspace at one tab, recorded when switching tabs inside a workspace. */
  | { kind: 'workspace-tab'; worktreeId: string; tabId: string }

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
  return isSimpleViewEntry(entry) || (typeof entry === 'object' && entry.kind !== 'workspace-tab')
}

/** The workspace an entry shows, or null for pages. */
export function historyEntryWorkspaceId(entry: WorktreeNavHistoryEntry): string | null {
  if (isViewEntry(entry)) {
    return null
  }
  return typeof entry === 'string' ? entry : entry.worktreeId
}

function isTaskStackEntry(entry: WorktreeNavHistoryEntry): boolean {
  return entry === 'tasks' || (typeof entry === 'object' && entry.kind === 'task-detail')
}

export function getHistoryEntryKey(entry: WorktreeNavHistoryEntry): string {
  if (typeof entry === 'string') {
    return isSimpleViewEntry(entry) ? `view:${entry}` : `worktree:${entry}`
  }
  if (entry.kind === 'workspace-tab') {
    return `worktree:${entry.worktreeId}:tab:${entry.tabId}`
  }
  if (entry.kind === 'settings') {
    return `view:settings:${entry.sectionId}`
  }
  if (entry.kind === 'automations-page') {
    return `view:automations-page:${automationsPageLocationKey(entry.location)}`
  }
  const sourceScope =
    entry.sourceContext?.provider === entry.source
      ? getTaskSourceCacheScope(entry.sourceContext)
      : 'legacy'
  if (entry.source === 'github') {
    return `view:task-detail:github:${sourceScope}:${entry.workItem.repoId}:${entry.workItem.type}:${entry.workItem.number}:${entry.initialTab ?? 'conversation'}`
  }
  if (entry.source === 'gitlab') {
    return `view:task-detail:gitlab:${sourceScope}:${entry.workItem.repoId}:${entry.workItem.type}:${entry.workItem.number}`
  }
  if (entry.source === 'jira') {
    return `view:task-detail:jira:${sourceScope}:${entry.issue.siteId ?? 'selected'}:${entry.issue.key}`
  }
  return `view:task-detail:linear:${sourceScope}:${entry.issue.workspaceId ?? 'selected'}:${entry.issue.id}`
}

type WorkspaceCatalog = Pick<AppState, 'folderWorkspaces' | 'worktreesByRepo'>

export function isLiveEntry(entry: WorktreeNavHistoryEntry, state: WorkspaceCatalog): boolean {
  const workspaceId = historyEntryWorkspaceId(entry)
  if (workspaceId === null) {
    return true
  }
  const workspaceScope = parseWorkspaceKey(workspaceId)
  if (workspaceScope?.type === 'folder') {
    return selectFolderWorkspaces(state).some(
      (workspace) => workspace.id === workspaceScope.folderWorkspaceId
    )
  }
  return findFirstIndexedWorktree(selectWorktreesByRepo(state), workspaceId) !== undefined
}

export function appendHistoryEntry(
  s: { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number },
  entry: WorktreeNavHistoryEntry
): { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number } {
  const workspaceId = historyEntryWorkspaceId(entry)
  if (workspaceId !== null && isPersonWorkspaceKey(workspaceId)) {
    return s
  }
  // Why: de-dup only against the current entry so A -> B -> A stays a valid stack; a workspace
  // already shown at one of its tabs is the same place.
  const current = s.worktreeNavHistory[s.worktreeNavHistoryIndex]
  const currentKey = current === undefined ? null : getHistoryEntryKey(current)
  const key = getHistoryEntryKey(entry)
  if (currentKey === key || currentKey?.startsWith(`${key}:tab:`)) {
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
    const workspaceId = historyEntryWorkspaceId(entry)
    if (workspaceId !== null && isLiveEntry(entry, catalog)) {
      return workspaceId
    }
  }
  return null
}

// Why: a closed tab of the workspace on screen is no longer a place to go back to.
export function isNavigableHistoryEntry(entry: WorktreeNavHistoryEntry, state: AppState): boolean {
  if (
    typeof entry !== 'object' ||
    entry.kind !== 'workspace-tab' ||
    state.activeView !== 'terminal' ||
    entry.worktreeId !== state.activeWorktreeId
  ) {
    return isLiveEntry(entry, state)
  }
  const tabs = state.unifiedTabsByWorktree[entry.worktreeId]
  return !tabs || tabs.some((tab) => tab.id === entry.tabId)
}

export function findPrevLiveWorktreeHistoryIndex(state: AppState): number | null {
  for (let i = state.worktreeNavHistoryIndex - 1; i >= 0; i--) {
    if (isNavigableHistoryEntry(state.worktreeNavHistory[i], state)) {
      return i
    }
  }
  return null
}

export function findPrevLiveNonTaskStackHistoryIndex(state: AppState): number | null {
  for (let i = state.worktreeNavHistoryIndex - 1; i >= 0; i--) {
    const entry = state.worktreeNavHistory[i]
    if (!isTaskStackEntry(entry) && isNavigableHistoryEntry(entry, state)) {
      return i
    }
  }
  return null
}

export function findNextLiveWorktreeHistoryIndex(state: AppState): number | null {
  for (let i = state.worktreeNavHistoryIndex + 1; i < state.worktreeNavHistory.length; i++) {
    if (isNavigableHistoryEntry(state.worktreeNavHistory[i], state)) {
      return i
    }
  }
  return null
}

/** Index to park on after closing `view`'s page: the nearest live prior entry, or the current index when there is none. */
export function rewindHistoryIndexPastView(
  state: AppState,
  view: WorktreeNavHistorySimpleViewEntry | 'settings'
): number {
  // Why: Automations and Settings record one entry per sub-page; closing leaves all of them behind.
  const isView = (entry?: WorktreeNavHistoryEntry): boolean =>
    view === 'automations'
      ? isAutomationsHistoryEntry(entry)
      : view === 'settings'
        ? typeof entry === 'object' && entry.kind === 'settings'
        : entry === view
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
  direction: 'back' | 'forward',
  leftSettings = false
): void {
  const state = get()
  const targetIndex =
    direction === 'back'
      ? findPrevLiveWorktreeHistoryIndex(state)
      : findNextLiveWorktreeHistoryIndex(state)
  if (targetIndex === null) {
    return
  }
  if (state.activeView === 'settings' && !leftSettings) {
    // Why: confirm discarding unsaved Settings edits before moving the cursor or changing views/panes.
    const go = (): void => navigateToIndex(get, set, direction, true)
    void leaveSettingsThen(() => get().activeView === 'settings', go)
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
      set({ worktreeNavHistoryIndex: targetIndex } as Partial<AppState>)
    } else {
      if (!activator) {
        // Why: warn (not a silent no-op) so a missing activator is diagnosable.
        console.warn(
          `go${direction === 'back' ? 'Back' : 'Forward'}Worktree called before worktree activator was registered`
        )
        return
      }
      // Why: `false` is the activator's only failure signal — advance the index only on success.
      const workspaceId = typeof targetEntry === 'string' ? targetEntry : targetEntry.worktreeId
      const result = activator(workspaceId)
      if (result !== false) {
        if (typeof targetEntry === 'object') {
          // A closed tab leaves the workspace on whatever tab it restores.
          get().activateTab(targetEntry.tabId, { worktreeId: workspaceId })
          // activateTab leaves the active file, terminal and tab type behind; focusGroup syncs them.
          const groupId = get().activeGroupIdByWorktree[workspaceId]
          if (groupId) {
            get().focusGroup(workspaceId, groupId)
          }
        }
        set({ worktreeNavHistoryIndex: targetIndex } as Partial<AppState>)
      }
    }
  } finally {
    set({ isNavigatingHistory: prevNavigating } as Partial<AppState>)
  }
}
