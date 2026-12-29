import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  createFolderParentListing,
  NO_HIDDEN_PROJECTS,
  type HiddenProjectRowRef,
  type HiddenProjects
} from '../../../../src/shared/project/catalog/hidden-projects'
import {
  filterWorkspaceRows,
  type WorkspaceRowFactReader
} from '../../../../src/shared/workspace-view/workspace-row-filters'
import {
  nameSearchMatches,
  prepareNameSearchQuery,
  WORKSPACE_NAME_SEARCH_PAIRS,
  withNameSearchTypos,
  type NameSearchQuery
} from '../../../../src/shared/palette-match/name-search-match'
import type { FilterState, Worktree } from './workspace-list-types'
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
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]> | undefined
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
    isSleeping: (w) => !isWorktreeActive(w)
  }
}

export function filterWorktrees(
  worktrees: Worktree[],
  filters: FilterState,
  /** A prepared query filters with it alone; text also retries with typos when nothing matched. */
  search: string | NameSearchQuery | null,
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId> = new Map(),
  hiddenProjects: HiddenProjects = NO_HIDDEN_PROJECTS,
  /** The list's nesting; a hidden project's row under a folder workspace stays listed. */
  childrenByParentIdentity?: ReadonlyMap<string, readonly Worktree[]>,
  extraSearchMatch?: (worktree: Worktree) => boolean
): Worktree[] {
  const result = filterWorkspaceRows(
    worktrees,
    filters,
    phoneRowFacts(worktrees, repoHostIdByRepoId, hiddenProjects, childrenByParentIdentity)
  )
  const q = typeof search === 'string' ? prepareNameSearchQuery(search) : search
  if (!q) {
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
  const matches = (query: NameSearchQuery) =>
    result.filter(
      (w) =>
        nameSearchMatches(
          query,
          [w.displayName, shortBranchName(w.branch), w.repo],
          WORKSPACE_NAME_SEARCH_PAIRS
        ) ||
        extraSearchMatch?.(w) === true ||
        extraDescendants?.has(getWorktreeRowIdentity(w)) === true
    )
  const exact = matches(q)
  const typoQuery = typeof search === 'string' && exact.length === 0 ? withNameSearchTypos(q) : null
  return typoQuery ? matches(typoQuery) : exact
}
