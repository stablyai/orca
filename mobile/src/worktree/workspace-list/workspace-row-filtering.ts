import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  createFolderParentListing,
  NO_HIDDEN_PROJECTS,
  type HiddenProjectRowRef,
  type HiddenProjects
} from '../../../../src/shared/project/catalog/hidden-projects'
import {
  filterWorkspaceRows,
  getWorkspaceStatusOnHost,
  type WorkspaceRowFactReader
} from '../../../../src/shared/workspace-view/workspace-row-filters'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import type { FilterState, Worktree } from './workspace-list-types'
import type { WorkspaceStatusDefinition } from '../../../../src/shared/worktree/types'
import { DEFAULT_WORKSPACE_STATUSES } from '../../../../src/shared/workspace/status/workspace-status-defaults'
import { resolveWorktreeHostId } from '../row-presentation/worktree-host-context-labels'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'
import { shortBranchName } from '../row-presentation/worktree-display-name'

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

/** The shared hidden-project checks for the host the phone resolves for each row; unknown hosts
 * fall to the shared check's own rule. */
export function phoneHiddenRowChecks(
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>,
  hiddenProjects: HiddenProjects
): {
  isHidden: (w: Worktree) => boolean
  isShownDefaultBranch: (w: Worktree) => boolean
  isFolderProjectAnchor?: (w: Worktree) => boolean
} {
  const rowRef = (w: Worktree): HiddenProjectRowRef => ({
    repoId: w.repoId,
    hostId: w.hostId ?? repoHostIdByRepoId.get(w.repoId)
  })
  const { isFolderProjectAnchor } = hiddenProjects
  const isHidden = (w: Worktree) => hiddenProjects.isRowHidden(rowRef(w))
  return {
    isHidden,
    isShownDefaultBranch: (w) => isDefaultBranchRow(w) && !isHidden(w),
    ...(isFolderProjectAnchor
      ? { isFolderProjectAnchor: (w: Worktree) => isFolderProjectAnchor(rowRef(w)) }
      : {})
  }
}

function hiddenWorkspacePredicate(
  worktrees: readonly Worktree[],
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>,
  hiddenProjects: HiddenProjects,
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]> | undefined
): (w: Worktree) => boolean {
  if (!hiddenProjects.any) {
    return () => false
  }
  const { isHidden, isFolderProjectAnchor } = phoneHiddenRowChecks(
    repoHostIdByRepoId,
    hiddenProjects
  )
  if (!childrenByParentIdentity?.size) {
    return isHidden
  }
  const parentByChild = new Map<string, string>()
  for (const [parent, children] of childrenByParentIdentity) {
    for (const child of children) {
      parentByChild.set(getWorktreeRowIdentity(child), parent)
    }
  }
  const isListedByFolderParent = createFolderParentListing(
    (id) => parentByChild.get(id),
    isFolderProjectAnchor
      ? new Set(worktrees.filter(isFolderProjectAnchor).map(getWorktreeRowIdentity))
      : undefined
  )
  return (w) => isHidden(w) && !isListedByFolderParent(getWorktreeRowIdentity(w))
}

function isDefaultBranchRow(w: Worktree): boolean {
  return w.defaultBranch ?? guessDefaultBranchWorkspace(w)
}

function phoneRowFacts(
  worktrees: readonly Worktree[],
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>,
  hiddenProjects: HiddenProjects,
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]> | undefined,
  statuses: readonly WorkspaceStatusDefinition[]
): WorkspaceRowFactReader<Worktree> {
  return {
    isArchived: (w) => w.isArchived === true,
    isInHiddenProject: hiddenWorkspacePredicate(
      worktrees,
      repoHostIdByRepoId,
      hiddenProjects,
      childrenByParentIdentity
    ),
    isProjectHidden: hiddenProjects.isProjectHidden,
    isFolderWorkspace: (w) => w.workspaceKind === 'folder-workspace',
    repoId: (w) => w.repoId,
    hostId: (w) => resolveWorktreeHostId(w, repoHostIdByRepoId),
    isOtherClient: (w) => w.desktopOtherClient === true,
    isDefaultBranch: isDefaultBranchRow,
    isAutomationCreated: (w) => w.automationCreated === true,
    isCliCreated: (w) => w.cliCreated === true,
    isDetachedHead: (w) => w.detachedHead === true,
    // Why the guess: #8873's exemption must fail open on hosts that predate isMainWorktree.
    isMainWorktree: (w) => w.isMainWorktree ?? guessDefaultBranchWorkspace(w),
    isSleeping: (w) => !isWorktreeActive(w),
    workspaceStatus: (w) =>
      getWorkspaceStatusOnHost(w, resolveWorktreeHostId(w, repoHostIdByRepoId), statuses)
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
  /** The board columns a row's status resolves against. */
  workspaceStatuses: readonly WorkspaceStatusDefinition[] = DEFAULT_WORKSPACE_STATUSES,
  extraSearchMatch?: (worktree: Worktree) => boolean
): Worktree[] {
  const result = filterWorkspaceRows(
    worktrees,
    filters,
    phoneRowFacts(
      worktrees,
      repoHostIdByRepoId,
      hiddenProjects,
      childrenByParentIdentity,
      workspaceStatuses
    )
  )
  const q = toComposedSearchQuery(foldSearchText(search.trim()))
  if (!q.lower) {
    return result
  }
  let extraDescendants: Set<string> | undefined
  if (extraSearchMatch && childrenByParentIdentity?.size) {
    extraDescendants = new Set<string>()
    const queue = result.filter(extraSearchMatch).map(getWorktreeRowIdentity)
    while (queue.length > 0) {
      for (const child of childrenByParentIdentity.get(queue.pop()!) ?? []) {
        const id = getWorktreeRowIdentity(child)
        if (!extraDescendants.has(id)) {
          extraDescendants.add(id)
          queue.push(id)
        }
      }
    }
  }
  return result.filter(
    (w) =>
      includesComposedSearchText(foldSearchText(w.displayName), q) ||
      includesComposedSearchText(foldSearchText(shortBranchName(w.branch)), q) ||
      includesComposedSearchText(foldSearchText(w.repo), q) ||
      extraSearchMatch?.(w) === true ||
      extraDescendants?.has(getWorktreeRowIdentity(w))
  )
}
