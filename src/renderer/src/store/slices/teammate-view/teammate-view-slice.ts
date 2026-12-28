// In-memory return target for leaving a viewed teammate workspace. Never persisted, so a restart
// always opens the owner's own workspace.
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type TeammateViewReturnTarget = {
  worktreeId: string
  workspaceKey: string | null
  executionHostId: ExecutionHostId | null
  activeRepoId: string | null
}

export type TeammateViewSlice = {
  /** The workspace Back restores when leaving a viewed teammate workspace. */
  teammateViewReturnTarget: TeammateViewReturnTarget | null
  /** Only `teammate-view-owner.ts` and mirror cleanup write this. */
  setTeammateViewReturnTarget: (target: TeammateViewReturnTarget | null) => void
}

export const createTeammateViewSlice: StateCreator<AppState, [], [], TeammateViewSlice> = (
  set
) => ({
  teammateViewReturnTarget: null,
  setTeammateViewReturnTarget: (target) =>
    set((state) => {
      const current = state.teammateViewReturnTarget
      if (
        current === target ||
        (current !== null &&
          target !== null &&
          current.worktreeId === target.worktreeId &&
          current.workspaceKey === target.workspaceKey &&
          current.executionHostId === target.executionHostId &&
          current.activeRepoId === target.activeRepoId)
      ) {
        return state
      }
      return { teammateViewReturnTarget: target }
    })
})
