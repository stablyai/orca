import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { createStore } from 'zustand/vanilla'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { resumeEphemeralVmWorkspace } from '@/lib/workspace/activation/sidebar-worktree-activation'
import {
  addToGridView,
  insertIntoGridView,
  type GridViewColumns,
  type GridViewDropSide
} from './grid-view-layout'
import { flushGridViewSave, setGridViewColumns } from './grid-view-store'
import { gridCellHost, gridViewStore, setGridCellHost } from './grid-view-core-store'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

// Bridge from the sidebar's pointer drag (not HTML5 drag) to the grid's drop layer.
type SidebarDragPointer = { x: number; y: number } | null

export type GridViewDropTarget = {
  /** The layout the drop applies to: the shown grid, or the active workspace alone. */
  columns: GridViewColumns
  anchorId: string
  side: GridViewDropSide
}

/** Null when the point is outside the grid; a null target means over the grid but not droppable there. */
type DropResolver = (x: number, y: number) => { target: GridViewDropTarget | null } | null

// sourceId: the grid cell being moved by its header; null for a drag from the sidebar.
const sidebarDragStore = createStore<{ pointer: SidebarDragPointer; sourceId: string | null }>(
  () => ({ pointer: null, sourceId: null })
)
let resolveDrop: DropResolver | null = null

export function subscribeGridViewSidebarDrag(
  listener: (pointer: SidebarDragPointer) => void
): () => void {
  return sidebarDragStore.subscribe((state) => listener(state.pointer))
}

export function registerGridViewDropResolver(resolver: DropResolver): () => void {
  resolveDrop = resolver
  return () => {
    if (resolveDrop === resolver) {
      resolveDrop = null
    }
  }
}

/** A lone workspace has nothing to reorder in the sidebar, but can still be dragged into the grid. */
export function hasGridViewDropTarget(): boolean {
  return resolveDrop !== null
}

export function trackGridViewSidebarDrag(
  x: number,
  y: number,
  sourceId: string | null = null
): void {
  sidebarDragStore.setState({ pointer: { x, y }, sourceId })
}

export function getGridViewDragSource(): string | null {
  return sidebarDragStore.getState().sourceId
}

export function endGridViewSidebarDrag(): void {
  const { pointer, sourceId } = sidebarDragStore.getState()
  if (pointer !== null || sourceId !== null) {
    sidebarDragStore.setState({ pointer: null, sourceId: null })
  }
}

/**
 * Beside the anchor cell; an anchor outside the view (focus mode elsewhere) just adds to the view. Built
 * from the saved columns, not the drawn ones, so cells not drawn just now (a host offline) are kept;
 * with no view yet, from the active workspace the drop landed on.
 */
function insertBesideOrAdd(
  target: GridViewDropTarget,
  workspaceId: string
): GridViewColumns | null {
  const saved = gridViewStore.getState().columns
  const base = saved.length > 0 ? saved : target.columns
  const anchorInView = base.some((column) => column.includes(target.anchorId))
  return anchorInView
    ? insertIntoGridView(base, workspaceId, target.anchorId, target.side)
    : addToGridView(base, workspaceId)
}

/** True when the release landed on the grid, which then owns the drop (even a refused one). */
export function commitGridViewSidebarDrop(
  x: number,
  y: number,
  workspaceIds: readonly string[],
  /** The dragged row's own host, when its card names one. */
  rowExecutionHostId?: ExecutionHostId
): boolean {
  const hit = resolveDrop?.(x, y) ?? null
  endGridViewSidebarDrag()
  if (!hit) {
    return false
  }
  const [workspaceId] = workspaceIds
  const next = hit.target && workspaceId ? insertBesideOrAdd(hit.target, workspaceId) : null
  if (next && workspaceId) {
    // A cell already in the view keeps the host it was added from; a new one takes its row's.
    const executionHostId =
      gridCellHost(workspaceId) ?? rowExecutionHostId ?? workspaceRowHost(workspaceId)
    const before = gridViewStore.getState()
    setGridViewColumns(next)
    if (before.columns.length === 0 && hit.target) {
      // A new view starts with the active workspace, on the host it is open on (as Add to View does).
      setGridCellHost(
        hit.target.anchorId,
        useAppStore.getState().activeWorkspaceExecutionHostId ?? undefined
      )
    }
    setGridCellHost(workspaceId, executionHostId)
    // A refused open (blocked path, missing workspace) leaves the grid as it was.
    if (
      !activateAndRevealWorkspace(workspaceId, executionHostId ? { executionHostId } : undefined)
    ) {
      gridViewStore.setState(before, true)
      return true
    }
    flushGridViewSave()
    void resumeEphemeralVmWorkspace(workspaceId)
  }
  return true
}

/** The host of a workspace's row, as Add to View uses it: the row's own, else its repo's. */
function workspaceRowHost(workspaceId: string): ExecutionHostId | undefined {
  const state = useAppStore.getState()
  const workspace = state.getKnownWorktreeById(workspaceId)
  if (!workspace) {
    return undefined
  }
  if (workspace.hostId) {
    return workspace.hostId
  }
  const repo = state.repos.find((candidate) => candidate.id === workspace.repoId)
  return repo ? getRepoExecutionHostId(repo) : undefined
}

type HeaderRepo = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>

/**
 * A project header's only workspace on that header's host, or null when it has none or several. The
 * same repo can list copies on several hosts; each host's header counts only its own.
 */
export function onlyWorkspaceIdOfRepoOnHost(
  state: { worktreesByRepo?: Record<string, readonly { id: string; hostId?: ExecutionHostId }[]> },
  repo: HeaderRepo
): string | null {
  const host = getRepoExecutionHostId(repo)
  const members = (selectWorktreesByRepo(state)?.[repo.id] ?? []).filter(
    (worktree) => getWorktreeExecutionHostId(worktree, repo) === host
  )
  return members.length === 1 ? members[0]!.id : null
}

/** A dragged project header adds its workspace when it has exactly one; true when released over the grid. */
export function dropProjectIntoGridView(repo: HeaderRepo, x: number, y: number): boolean {
  const workspaceId = onlyWorkspaceIdOfRepoOnHost(useAppStore.getState(), repo)
  return commitGridViewSidebarDrop(
    x,
    y,
    workspaceId ? [workspaceId] : [],
    getRepoExecutionHostId(repo)
  )
}

type FolderWorkspaceRow = Pick<
  FolderWorkspace,
  'id' | 'projectGroupId' | 'isArchived' | 'connectionId' | 'executionHostId'
>

/**
 * A folder project's only workspace, or null when it has none or several. With `hostId` (a header for
 * one host's copy of the group), only that host's workspaces count.
 */
export function onlyFolderWorkspaceKeyOfProjectGroup(
  state: {
    folderWorkspaces?: readonly FolderWorkspaceRow[]
    projectGroups?: readonly Pick<ProjectGroup, 'id' | 'connectionId' | 'executionHostId'>[]
  },
  projectGroupId: string,
  hostId?: string
): string | null {
  const members = (selectFolderWorkspaces(state) ?? []).filter(
    (workspace) =>
      workspace.projectGroupId === projectGroupId &&
      !workspace.isArchived &&
      // The folder catalog's own rule: an unstamped row takes its project group's host.
      (hostId === undefined ||
        getFolderWorkspaceHostId(workspace, state.projectGroups ?? []) === hostId)
  )
  return members.length === 1 ? folderWorkspaceKey(members[0]!.id) : null
}

/** A dragged folder project header adds its workspace when it has exactly one; true when released over the grid. */
export function dropProjectGroupIntoGridView(
  projectGroupId: string,
  x: number,
  y: number,
  hostId?: string
): boolean {
  const workspaceKey = onlyFolderWorkspaceKeyOfProjectGroup(
    useAppStore.getState(),
    projectGroupId,
    hostId
  )
  const executionHostId = hostId ? normalizeExecutionHostId(hostId) : null
  return commitGridViewSidebarDrop(
    x,
    y,
    workspaceKey ? [workspaceKey] : [],
    executionHostId ?? undefined
  )
}

/** The folder project header drag's grid hooks: follow the pointer, and drop when released over the grid. */
export const gridViewProjectGroupDrag = {
  end: endGridViewSidebarDrag,
  track: (event: { clientX: number; clientY: number }): void =>
    trackGridViewSidebarDrag(event.clientX, event.clientY),
  drop: (
    session: { promoted: boolean; groupId: string; rootProjectHeaderHostId?: string },
    event: { clientX: number; clientY: number }
  ): boolean =>
    session.promoted &&
    dropProjectGroupIntoGridView(
      session.groupId,
      event.clientX,
      event.clientY,
      session.rootProjectHeaderHostId
    )
}
