import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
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
import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../src/shared/quick-open/quick-open-path-search'
import type { FilterState, Worktree } from './workspace-list-types'
import { resolveWorktreeHostId } from '../row-presentation/worktree-host-context-labels'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'

function hostRepoGroupKey(hostId: string, repoId: string): string {
  return `${hostId}\n${repoId}`
}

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
): { isHidden: (w: Worktree) => boolean; isFolderProjectAnchor?: (w: Worktree) => boolean } {
  const rowRef = (w: Worktree): HiddenProjectRowRef => ({
    repoId: w.repoId,
    hostId: w.hostId ?? repoHostIdByRepoId.get(w.repoId)
  })
  const { isFolderProjectAnchor } = hiddenProjects
  return {
    isHidden: (w) => hiddenProjects.isRowHidden(rowRef(w)),
    ...(isFolderProjectAnchor
      ? { isFolderProjectAnchor: (w: Worktree) => isFolderProjectAnchor(rowRef(w)) }
      : {})
  }
}

function phoneRowFacts(
  worktrees: readonly Worktree[],
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>,
  hiddenProjects: HiddenProjects,
  childrenByParentIdentity: ReadonlyMap<string, readonly Worktree[]> | undefined,
  projectGroupIdByRepoId: ReadonlyMap<string, string | null>
): WorkspaceRowFactReader<Worktree> {
  const parentByChild = new Map(
    [...(childrenByParentIdentity ?? [])].flatMap(([parent, children]) =>
      children.map((child) => [getWorktreeRowIdentity(child), parent] as const)
    )
  )
  const { isHidden, isFolderProjectAnchor } = phoneHiddenRowChecks(
    repoHostIdByRepoId,
    hiddenProjects
  )
  const isListedByFolderParent = createFolderParentListing(
    (id) => parentByChild.get(id),
    isFolderProjectAnchor
      ? new Set(worktrees.filter(isFolderProjectAnchor).map(getWorktreeRowIdentity))
      : undefined
  )
  return {
    isArchived: (w) => w.isArchived === true,
    isInHiddenProject: (w) => isHidden(w) && !isListedByFolderParent(getWorktreeRowIdentity(w)),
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
    projectGroupId: (w) => {
      if (w.workspaceKind === 'folder-workspace') {
        return projectGroupIdFromRepoId(w.repoId) ?? undefined
      }
      const key = hostRepoGroupKey(resolveWorktreeHostId(w, repoHostIdByRepoId), w.repoId)
      return projectGroupIdByRepoId.has(key) ? projectGroupIdByRepoId.get(key) : undefined
    },
    isSleeping: (w) => !isWorktreeActive(w)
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
  /** Repos that reported a group. An omitted id stays unknown, so the row stays visible. */
  projectGroupRepos?: readonly {
    id: string
    projectGroupId?: string | null
    connectionId?: string | null
    executionHostId?: string | null
  }[],
  /** Keep rows that match a group-name search even when their own labels do not. */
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
      projectGroupIdByRepoIdFromCatalog(projectGroupRepos ?? [])
    )
  )
  const q = toComposedSearchQuery(search.trim())
  if (!q.lower) {
    return result
  }
  const extraDescendants = new Set<string>()
  if (extraSearchMatch && childrenByParentIdentity?.size) {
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
      includesComposedSearchText(w.displayName.toLowerCase(), q) ||
      includesComposedSearchText(w.branch.toLowerCase(), q) ||
      includesComposedSearchText(w.repo.toLowerCase(), q) ||
      extraSearchMatch?.(w) === true ||
      extraDescendants.has(getWorktreeRowIdentity(w))
  )
}

/** Only repos that reported a group. Keyed by host and repo so two hosts can disagree. */
export function projectGroupIdByRepoIdFromCatalog(
  repos: readonly {
    id: string
    projectGroupId?: string | null
    connectionId?: string | null
    executionHostId?: string | null
  }[]
): Map<string, string | null> {
  const groups = new Map<string, string | null>()
  for (const repo of repos) {
    if (repo.projectGroupId !== undefined) {
      groups.set(hostRepoGroupKey(getRepoExecutionHostId(repo), repo.id), repo.projectGroupId)
    }
  }
  return groups
}
