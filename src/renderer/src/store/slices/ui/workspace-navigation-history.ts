import { isStartPageHandingOver, shownStartPage } from './start-page-state'
import { previewWorkspaceHistory } from './app-rail-preview-history'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { JiraIssue } from '#shared/jira/jira-types'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import * as Websites from '#shared/browser/pinned-websites'
import { isPluginContentSwitchedOff } from '#shared/plugins/plugin-system-settings'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import {
  automationsPageLocationKey,
  isAutomationsHistoryEntry,
  type AutomationsPageLocation
} from './automations-page-location'
import type { WindowOwnershipSnapshot as OwnershipSnap } from '#shared/window-ownership/window-claims'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  isLiveWorkspaceHistoryEntry,
  type WorkspaceNavigationCatalog
} from './workspace-navigation-live-entry'
import {
  readWorkspaceHistoryEntry,
  workspaceHistoryEntry,
  workspaceHistoryEntryMatches
} from './workspace-navigation-workspace-entry'

// Why: bound per-session history growth; 50 keeps goBack/goForward's linear scans cheap yet is never hit in normal use.
export const MAX_WORKSPACE_HISTORY = 50

// Why: entries may be page sentinels, not just worktree IDs; names keep the "worktree" prefix for call-site stability.
type WorktreeNavHistorySimpleViewEntry =
  | 'tasks'
  | 'automations'
  | 'artifacts'
  | 'skills'
  | 'plugins'
const SIMPLE_VIEW_ENTRIES: readonly WorktreeNavHistorySimpleViewEntry[] = [
  'tasks',
  'automations',
  'artifacts',
  'skills',
  'plugins'
]
type WorktreeNavHistoryTaskDetailEntry =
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
type WorktreeNavHistoryAutomationsPageEntry = {
  kind: 'automations-page'
  location: AutomationsPageLocation
}
/** An open plugin page or pinned website; names are kept because the plugin may be gone when the entry is replayed. */
export type WorktreeNavHistoryPluginPageEntry = {
  kind: 'plugin-page'
  tabKey: `plugin:${string}` | Websites.WebsitePageKey
  title: string
  pluginName: string
}
export type WorktreeNavHistoryViewEntry =
  | { kind: 'start-page'; id: number }
  | WorktreeNavHistorySimpleViewEntry
  | WorktreeNavHistoryTaskDetailEntry
  | WorktreeNavHistoryAutomationsPageEntry
  | WorktreeNavHistoryPluginPageEntry
export type WorktreeNavHistoryEntry = (string & {}) | WorktreeNavHistoryViewEntry

export type WorktreeNavHistorySlice = {
  // Linear history, oldest -> newest.
  worktreeNavHistory: WorktreeNavHistoryEntry[]
  // Index into worktreeNavHistory pointing at the active entry; -1 means empty.
  worktreeNavHistoryIndex: number
  // Why: true during goBack/goForward so recordWorktreeVisit skips re-recording a history-driven navigation.
  isNavigatingHistory: boolean
  /** Tab keys of the plugin pages that can open now; null until the plugin list has loaded. */
  livePluginPages: readonly string[] | null

  recordWorktreeVisit: (worktreeId: string, executionHostId?: ExecutionHostId) => void
  recordViewVisit: (entry: WorktreeNavHistoryViewEntry) => void
  goBackWorktree: () => void
  goForwardWorktree: () => void
}

type ActivateFn = (worktreeId: string, executionHostId?: ExecutionHostId) => unknown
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
  if (entry.kind === 'start-page') {
    return `view:start-page:${entry.id}`
  }
  if (entry.kind === 'plugin-page') {
    return `view:plugin-page:${entry.tabKey}`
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

function isSameHistoryEntry(
  a: WorktreeNavHistoryEntry | undefined,
  b: WorktreeNavHistoryEntry
): boolean {
  // Skips building keys for workspaces: Back/Forward availability is checked on every store update.
  if (typeof a !== 'object' || typeof b === 'string') {
    return a === b
  }
  if (a.kind !== b.kind) {
    return false
  }
  return getHistoryEntryKey(a) === getHistoryEntryKey(b)
}

export function isLiveEntry(
  entry: WorktreeNavHistoryEntry,
  state: WorkspaceNavigationCatalog &
    Partial<
      Pick<AppState, 'settings' | 'startPages' | 'pendingWorktreeCreations' | 'livePluginPages'>
    >,
  snap?: OwnershipSnap
): boolean {
  if (typeof entry === 'object' && entry.kind === 'start-page') {
    const page = state.startPages?.find(({ id }) => id === entry.id)
    return (
      page !== undefined &&
      state.settings?.experimentalUnifiedSidebar === true &&
      !isStartPageHandingOver(page, state.pendingWorktreeCreations ?? {})
    )
  }
  if (typeof entry === 'object' && entry.kind === 'plugin-page') {
    if (Websites.isWebsitePageKey(entry.tabKey)) {
      return Websites.hasPinnedWebsite(state.settings, entry.tabKey)
    }
    // The loaded list decides: a plugin a team requires runs even while it is in `disabledPlugins`.
    return state.livePluginPages
      ? state.settings?.pluginSystemEnabled !== false &&
          state.livePluginPages.includes(entry.tabKey)
      : !isPluginContentSwitchedOff(state.settings ?? undefined, entry.tabKey)
  }
  if (entry === 'skills') {
    return state.settings?.skillsPageAvailable === true
  }
  return isViewEntry(entry) || isLiveWorkspaceHistoryEntry(entry, state, snap)
}

function isPluginsHistoryEntry(entry?: WorktreeNavHistoryEntry): boolean {
  return entry === 'plugins' || (typeof entry === 'object' && entry.kind === 'plugin-page')
}

/** The view that shows `entry`. */
export function viewOfHistoryEntry(entry: WorktreeNavHistoryEntry): AppState['activeView'] {
  if (!isViewEntry(entry)) {
    return 'terminal'
  }
  if (typeof entry === 'string') {
    return entry
  }
  switch (entry.kind) {
    case 'start-page':
      return 'terminal'
    case 'task-detail':
      return 'tasks'
    case 'automations-page':
      return 'automations'
    case 'plugin-page':
      return 'plugins'
  }
}

// A duplicate returns the whole state, which would overwrite the activation's other changes.
export function appendWorkspaceVisit(
  state: AppState,
  id: string,
  executionHostId?: ExecutionHostId | null
): Partial<AppState> | null {
  const current = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
  // A restored entry can predate the row that spells its host.
  const entry =
    typeof current === 'string' && workspaceHistoryEntryMatches(state, current, id, executionHostId)
      ? current
      : workspaceHistoryEntry(state, id, executionHostId)
  const next = appendHistoryEntry(state, entry)
  const preview = state.appRailPreview && previewWorkspaceHistory(state, entry, appendHistoryEntry)
  const patch = next === state ? null : next
  return preview?.appRailPreview ? { ...patch, ...preview } : patch
}

export function appendHistoryEntry(
  s: { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number },
  entry: WorktreeNavHistoryEntry
): { worktreeNavHistory: WorktreeNavHistoryEntry[]; worktreeNavHistoryIndex: number } {
  if (
    typeof entry === 'string' &&
    isPersonWorkspaceKey(readWorkspaceHistoryEntry(entry).worktreeId)
  ) {
    return s
  }
  // Why: de-dup only against the current entry so A -> B -> A stays a valid stack.
  if (isSameHistoryEntry(s.worktreeNavHistory[s.worktreeNavHistoryIndex], entry)) {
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
  catalog: WorkspaceNavigationCatalog
): string | null {
  for (let i = index; i >= 0; i--) {
    const entry = history[i]
    if (!isViewEntry(entry) && isLiveEntry(entry, catalog)) {
      return entry
    }
  }
  return null
}

export function findLastVisitedLiveWorkspaceId(
  history: readonly WorktreeNavHistoryEntry[],
  index: number,
  catalog: WorkspaceNavigationCatalog
): string | null {
  const entry = findLastVisitedLiveWorkspaceEntry(history, index, catalog)
  return entry === null ? null : readWorkspaceHistoryEntry(entry).worktreeId
}

/** Nearest live entry in the `step` direction, skipping repeats of the current one left by a deleted entry between them. */
function findLiveHistoryIndex(state: AppState, step: -1 | 1, snap?: OwnershipSnap): number | null {
  const { worktreeNavHistory: history, worktreeNavHistoryIndex: cursor } = state
  for (let i = cursor + step; i >= 0 && i < history.length; i += step) {
    if (isLiveEntry(history[i], state, snap) && !isSameHistoryEntry(history[cursor], history[i])) {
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

export function taskHistoryDetail(
  data: AppState['taskPageData']
): WorktreeNavHistoryTaskDetailEntry | null {
  return data.openGitHubWorkItem
    ? ({
        kind: 'task-detail',
        source: 'github',
        workItem: data.openGitHubWorkItem,
        sourceContext: data.openGitHubSourceContext,
        initialTab: data.openGitHubInitialTab
      } as const)
    : data.openGitLabWorkItem
      ? ({
          kind: 'task-detail',
          source: 'gitlab',
          workItem: data.openGitLabWorkItem,
          sourceContext: data.openGitLabSourceContext
        } as const)
      : data.openLinearIssue
        ? ({
            kind: 'task-detail',
            source: 'linear',
            issue: data.openLinearIssue,
            sourceContext: data.openLinearSourceContext
          } as const)
        : data.openJiraIssue
          ? ({
              kind: 'task-detail',
              source: 'jira',
              issue: data.openJiraIssue,
              sourceContext: data.openJiraSourceContext
            } as const)
          : null
}

/** Escape reveals the opener, which may be ahead of the composer after Back. */
export function historyIndexAfterLeavingStartPage(
  state: AppState,
  view: AppState['activeView']
): number {
  const { worktreeNavHistory: history, worktreeNavHistoryIndex: cursor } = state
  const current = history[cursor]
  if (state.isNavigatingHistory || typeof current !== 'object' || current.kind !== 'start-page') {
    return cursor
  }
  const openerPage = state.startPages.find(({ id }) => id === current.id)?.returnToPluginPage
  const matches = (entry: WorktreeNavHistoryEntry): boolean => {
    if (view === 'terminal') {
      return workspaceHistoryEntryMatches(
        state,
        entry,
        state.activeWorktreeId,
        state.activeWorkspaceExecutionHostId
      )
    }
    if (view === 'tasks') {
      return isSameHistoryEntry(entry, taskHistoryDetail(state.taskPageData) ?? 'tasks')
    }
    if (view === 'plugins') {
      return openerPage === undefined
        ? entry === 'plugins'
        : typeof entry === 'object' && entry.kind === 'plugin-page' && entry.tabKey === openerPage
    }
    return view === 'automations' ? isAutomationsHistoryEntry(entry) : entry === view
  }
  for (let distance = 1; distance < history.length; distance++) {
    if (cursor >= distance && matches(history[cursor - distance])) {
      return cursor - distance
    }
    if (cursor + distance < history.length && matches(history[cursor + distance])) {
      return cursor + distance
    }
  }
  return cursor
}

/** Nearest live history entry matching what `'terminal'` shows (a shown start page, else the active workspace). */
export function findLiveTerminalHistoryIndex(
  state: AppState,
  cursor = state.worktreeNavHistoryIndex
): number | null {
  const { worktreeNavHistory: history } = state
  const shown =
    state.settings?.experimentalUnifiedSidebar === true
      ? shownStartPage(state.startPages)
      : undefined
  if (history.length === 0 || (!shown && state.activeWorktreeId === null)) {
    return null
  }
  const matches = (entry: WorktreeNavHistoryEntry): boolean =>
    (shown
      ? typeof entry === 'object' && entry.kind === 'start-page' && entry.id === shown.id
      : workspaceHistoryEntryMatches(
          state,
          entry,
          state.activeWorktreeId,
          state.activeWorkspaceExecutionHostId
        )) && isLiveEntry(entry, state)
  const origin = Math.min(Math.max(cursor, 0), history.length - 1)
  const maxDistance = Math.max(origin, history.length - 1 - origin)
  for (let d = 0; d <= maxDistance; d++) {
    if (origin >= d && matches(history[origin - d])) {
      return origin - d
    }
    if (d > 0 && origin + d < history.length && matches(history[origin + d])) {
      return origin + d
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
    view === 'automations'
      ? isAutomationsHistoryEntry(entry)
      : view === 'plugins'
        ? isPluginsHistoryEntry(entry)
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

export function canGoBackWorktreeHistory(state: AppState, snap?: OwnershipSnap): boolean {
  return findLiveHistoryIndex(state, -1, snap) !== null
}

export function canGoForwardWorktreeHistory(state: AppState, snap?: OwnershipSnap): boolean {
  return findLiveHistoryIndex(state, 1, snap) !== null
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
  livePluginPages: null,

  recordWorktreeVisit: (id, executionHostId) =>
    set((s) => appendWorkspaceVisit(s, id, executionHostId) ?? s),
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
  const targetIndex = findLiveHistoryIndex(state, direction === 'back' ? -1 : 1)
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
      const { worktreeId, executionHostId } = readWorkspaceHistoryEntry(targetEntry)
      if (activator(worktreeId, executionHostId) !== false) {
        const preview = previewWorkspaceHistory(get(), targetEntry, direction, targetIndex)
        set({ worktreeNavHistoryIndex: targetIndex, ...preview })
      }
    }
  } finally {
    set({ isNavigatingHistory: prevNavigating } as Partial<AppState>)
  }
}
