// Which teammate's workspace this window shows in place of a shared agent's Home. In memory only:
// no session field reads it, so a restart always lands on the owner's own tabs.
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { PersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'

export type TeammateViewSlice = {
  /** The teammate workspace shown in place of each Home, by the Home's workspace key. */
  teammateViewByHome: Readonly<Record<string, PersonWorkspaceKey>>
  /** Only `teammate-view-owner.ts` calls this; every entry path goes through it there. */
  setTeammateView: (home: string, view: PersonWorkspaceKey | null) => void
}

export const createTeammateViewSlice: StateCreator<AppState, [], [], TeammateViewSlice> = (
  set
) => ({
  teammateViewByHome: {},
  setTeammateView: (home, view) =>
    set((state) => {
      if ((state.teammateViewByHome[home] ?? null) === view) {
        return state
      }
      const next = { ...state.teammateViewByHome }
      if (view) {
        next[home] = view
      } else {
        delete next[home]
      }
      return { teammateViewByHome: next }
    })
})

/** The workspace the main area draws for the active one: a teammate's in place of a viewed Home. */
export function selectRenderedWorkspaceId(
  state: Pick<AppState, 'activeWorktreeId' | 'teammateViewByHome'>
): string | null {
  const active = state.activeWorktreeId
  return active ? (state.teammateViewByHome[active] ?? active) : null
}
