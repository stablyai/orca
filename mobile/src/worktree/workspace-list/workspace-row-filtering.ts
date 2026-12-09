import { chatPaneKeySessionId } from '../../../../src/shared/agent-session/view/chat-pane-address'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  isListedByFolderWorkspace,
  NO_HIDDEN_PROJECTS,
  type HiddenProjects
} from '../../../../src/shared/project/catalog/hidden-projects'
import {
  filterWorkspaceRows,
  type WorkspaceRowFactReader
} from '../../../../src/shared/workspace-view/workspace-row-filters'
import {
  inactiveWorkspaceClock,
  workspaceIdleMs
} from '../../../../src/shared/workspace-view/inactive-workspace-visibility'
import type { FilterState, Worktree } from './workspace-list-types'
import { resolveWorktreeHostId } from '../row-presentation/worktree-host-context-labels'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'

// Idle prompts have no recent output; live terminals or unread output still count as active.
export function isWorktreeActive(
  w: Pick<Worktree, 'hasHostSidebarActivity' | 'status' | 'liveTerminalCount'> & {
    unread?: boolean
  }
): boolean {
  return w.hasHostSidebarActivity !== undefined
    ? w.hasHostSidebarActivity
    : Boolean(w.unread) || (w.status ? w.status !== 'inactive' : w.liveTerminalCount > 0)
}

// Older hosts omit the main-worktree flag; use the legacy branch heuristic.
function guessDefaultBranchWorkspace(w: Worktree): boolean {
  if (w.isMainWorktree !== undefined) {
    return w.isMainWorktree && w.branch.trim() !== ''
  }
  const branch = w.branch.replace(/^refs\/heads\//, '')
  return branch === 'main' || branch === 'master'
}

// As on the desktop: an agent not done whose terminal is alive, or a chat, however stale its status.
export function hasUnfinishedAgent(w: Pick<Worktree, 'agents'>): boolean {
  return (w.agents ?? []).some(
    (agent) =>
      agent.state !== 'done' &&
      agent.restoredUnconfirmed !== true &&
      (agent.hasLivePty === true || chatPaneKeySessionId(agent.paneKey) !== null)
  )
}

// The same host the phone resolves for the row; unknown hosts fall to the shared check's own rule.
export function isPhoneRowInHiddenProject(
  w: Worktree,
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>,
  hiddenProjects: HiddenProjects
): boolean {
  return hiddenProjects.isRowHidden({
    repoId: w.repoId,
    hostId: w.hostId ?? repoHostIdByRepoId.get(w.repoId)
  })
}

function phoneRowFacts(
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>,
  hiddenProjects: HiddenProjects,
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]> | undefined,
  inactiveWorkspaceNow: number
): WorkspaceRowFactReader<Worktree> {
  const parentByChild = new Map(
    [...(childrenByParentIdentity ?? [])].flatMap(([parent, children]) =>
      children.map((child) => [getWorktreeRowIdentity(child), parent] as const)
    )
  )
  return {
    isArchived: (w) => w.isArchived === true,
    isInHiddenProject: (w) =>
      isPhoneRowInHiddenProject(w, repoHostIdByRepoId, hiddenProjects) &&
      !isListedByFolderWorkspace(getWorktreeRowIdentity(w), (id) => parentByChild.get(id)),
    isProjectHidden: hiddenProjects.isProjectHidden,
    isFolderWorkspace: (w) => w.workspaceKind === 'folder-workspace',
    repoId: (w) => w.repoId,
    hostId: (w) => resolveWorktreeHostId(w, repoHostIdByRepoId),
    isOtherClient: (w) => w.desktopOtherClient === true,
    isDefaultBranch: (w) => w.defaultBranch ?? guessDefaultBranchWorkspace(w),
    isAutomationCreated: (w) => w.automationCreated === true,
    isCliCreated: (w) => w.cliCreated === true,
    isDetachedHead: (w) => w.detachedHead === true,
    // Why the guess: #8873's exemption must fail open on hosts that predate isMainWorktree.
    isMainWorktree: (w) => w.isMainWorktree ?? guessDefaultBranchWorkspace(w),
    isSleeping: (w) => !isWorktreeActive(w),
    idleMs: (w) =>
      workspaceIdleMs({
        lastActiveAt: w.lastActivityAt,
        inUse:
          w.isPinned === true ||
          w.isActive === true ||
          w.status === 'working' ||
          w.status === 'permission' ||
          hasUnfinishedAgent(w),
        now: inactiveWorkspaceNow
      })
  }
}

export function filterWorktrees(
  worktrees: Worktree[],
  filters: FilterState,
  search: string,
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId> = new Map(),
  hiddenProjects: HiddenProjects = NO_HIDDEN_PROJECTS,
  /** The list's nesting; a hidden project's row under a folder workspace stays listed. */
  childrenByParentIdentity?: ReadonlyMap<string, readonly Worktree[]>,
  now: number = Date.now()
): Worktree[] {
  const q = search.trim().toLowerCase()
  // A search still finds a workspace "Hide inactive" leaves out of the list.
  const listFilters = q ? { ...filters, hideInactiveWorkspaces: false } : filters
  const result = filterWorkspaceRows(
    worktrees,
    listFilters,
    phoneRowFacts(
      repoHostIdByRepoId,
      hiddenProjects,
      childrenByParentIdentity,
      inactiveWorkspaceClock(listFilters.hideInactiveWorkspaces, now)
    )
  )
  if (!q) {
    return result
  }
  return result.filter(
    (w) =>
      w.displayName.toLowerCase().includes(q) ||
      w.branch.toLowerCase().includes(q) ||
      w.repo.toLowerCase().includes(q)
  )
}
