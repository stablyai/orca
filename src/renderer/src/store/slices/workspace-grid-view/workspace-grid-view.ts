import type { StateCreator } from 'zustand'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  addWorkspaceGridViewMember,
  removeWorkspaceGridViewMember
} from '@/lib/workspace/grid-view/workspace-grid-view-membership'
import type { AppState } from '../../types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { findKnownWorktreeById } from '../worktrees/listing/detected-worktree-meta'
import { loadWorkspaceGridView, updateStoredWorkspaceGridView } from './workspace-grid-view-storage'

export type WorkspaceGridViewSlice = {
  /** Workspaces shown together on the grid view, in cell order. Window presentation only: never
   *  sent to paired hosts or mobile clients. */
  workspaceGridViewMemberIds: readonly string[]
  /** The host each member was last shown on. Ids omit the host (STA-4343), so an unfocused cell
   *  would otherwise fall back to another host's copy. Saved per device with the membership. */
  workspaceGridViewHostIdById: Readonly<Record<string, ExecutionHostId>>
  addWorkspaceToGridView: (workspaceId: string, executionHostId?: ExecutionHostId) => void
  removeWorkspaceFromGridView: (workspaceId: string) => void
  rememberWorkspaceGridViewHost: (workspaceId: string, executionHostId: ExecutionHostId) => void
}

/** The catalog fields a grid view member is resolved from, for key-scoped subscriptions. */
export const GRID_VIEW_CATALOG_FIELDS = [
  'worktreesByRepo',
  'folderWorkspaces',
  'repos',
  'projectGroups',
  'detectedWorktreesByRepo',
  'floatingWorkspacePath'
] as const

export type GridViewCatalogState = Parameters<typeof findKnownWorktreeById>[0]

/** Whether a stored member still names a worktree or folder workspace this window knows. */
export function isKnownGridViewWorkspace(
  state: GridViewCatalogState,
  workspaceId: string
): boolean {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return selectFolderWorkspaces(state).some((row) => row.id === scope.folderWorkspaceId)
  }
  return findKnownWorktreeById(state, workspaceId) !== undefined
}

export const createWorkspaceGridViewSlice: StateCreator<
  AppState,
  [],
  [],
  WorkspaceGridViewSlice
> = (set, get) => {
  // A new member's pin is written with it, so a restart can never restore the member without it.
  const commit = (
    next: readonly string[],
    pin?: Readonly<Record<string, ExecutionHostId>>
  ): void => {
    const previous = get().workspaceGridViewMemberIds
    if (next === previous) {
      return
    }
    const hostIdById = Object.fromEntries(
      Object.entries({ ...get().workspaceGridViewHostIdById, ...pin }).filter(([id]) =>
        next.includes(id)
      )
    )
    set({ workspaceGridViewMemberIds: next, workspaceGridViewHostIdById: hostIdById })
    updateStoredWorkspaceGridView({
      addedIds: next.filter((id) => !previous.includes(id)),
      removedIds: previous.filter((id) => !next.includes(id)),
      hostIdById: pin
    })
  }
  const restored = loadWorkspaceGridView()

  return {
    workspaceGridViewMemberIds: restored.memberIds,
    workspaceGridViewHostIdById: restored.hostIdById,

    addWorkspaceToGridView: (workspaceId, executionHostId) => {
      const state = get()
      commit(
        addWorkspaceGridViewMember(
          state.workspaceGridViewMemberIds,
          workspaceId,
          state.activeWorktreeId,
          (memberId) => isKnownGridViewWorkspace(state, memberId)
        ),
        executionHostId ? { [workspaceId]: executionHostId } : undefined
      )
      // Already a member (another host's copy taking the cell over): only the pin changes.
      if (executionHostId) {
        get().rememberWorkspaceGridViewHost(workspaceId, executionHostId)
      }
    },

    removeWorkspaceFromGridView: (workspaceId) => {
      commit(removeWorkspaceGridViewMember(get().workspaceGridViewMemberIds, workspaceId))
    },

    rememberWorkspaceGridViewHost: (workspaceId, executionHostId) => {
      const { workspaceGridViewMemberIds, workspaceGridViewHostIdById } = get()
      if (
        !workspaceGridViewMemberIds.includes(workspaceId) ||
        workspaceGridViewHostIdById[workspaceId] === executionHostId
      ) {
        return
      }
      set({
        workspaceGridViewHostIdById: {
          ...workspaceGridViewHostIdById,
          [workspaceId]: executionHostId
        }
      })
      updateStoredWorkspaceGridView({ hostIdById: { [workspaceId]: executionHostId } })
    }
  }
}
