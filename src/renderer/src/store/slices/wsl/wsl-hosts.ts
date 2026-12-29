import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { WslHostStatus } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { persistedUIValuesEqual } from '../../../../../shared/collections/persisted-ui-equality'

/** Each WSL host's connection status as main's liveness owner publishes it, by environment id. */
export type WslHostsSlice = {
  wslHostStatuses: Readonly<Record<string, WslHostStatus>>
  applyWslHostStatus: (status: WslHostStatus) => void
  /** For hosts removed from the list: main publishes nothing more about them. */
  forgetWslHostStatuses: (environmentIds: readonly string[]) => void
  /** Whether this build ships the server files WSL hosts deploy from; unknown until main answers. */
  wslHostServerFiles: 'unknown' | 'present' | 'missing'
  setWslHostServerFiles: (present: boolean) => void
  /** False in serve-only: no host is added and no project moved. False until main answers, so Add and Move never flash. */
  wslHostsAcceptNewWork: boolean
  /** True only once main answered serve-only; drives the "paused" notice, never a flash in open. */
  wslHostsNewWorkPaused: boolean
  setWslHostsAcceptNewWork: (accepts: boolean) => void
  /** Stage 2, as main's switch reads it (the code's rollout, or a cached policy): bridge projects move on their own. Off until main answers. */
  wslMoveAutoMovesBridgeProjects: boolean
  setWslMoveAutoMovesBridgeProjects: (on: boolean) => void
  /** The bridge's end state, as main read it at launch: local bridge projects are offline. Off until main answers. */
  wslBridgeOffline: boolean
  setWslBridgeOffline: (on: boolean) => void
}

export const createWslHostsSlice: StateCreator<AppState, [], [], WslHostsSlice> = (set) => ({
  wslHostStatuses: {},
  wslHostServerFiles: 'unknown',
  setWslHostServerFiles: (present) => set({ wslHostServerFiles: present ? 'present' : 'missing' }),
  wslHostsAcceptNewWork: false,
  wslHostsNewWorkPaused: false,
  setWslHostsAcceptNewWork: (accepts) =>
    set({ wslHostsAcceptNewWork: accepts, wslHostsNewWorkPaused: !accepts }),
  wslMoveAutoMovesBridgeProjects: false,
  setWslMoveAutoMovesBridgeProjects: (on) => set({ wslMoveAutoMovesBridgeProjects: on }),
  wslBridgeOffline: false,
  setWslBridgeOffline: (on) => set({ wslBridgeOffline: on }),
  applyWslHostStatus: (status) =>
    set((state) => {
      const current = state.wslHostStatuses[status.environmentId]
      if (persistedUIValuesEqual(current, status)) {
        return state
      }
      return { wslHostStatuses: { ...state.wslHostStatuses, [status.environmentId]: status } }
    }),
  forgetWslHostStatuses: (environmentIds) =>
    set((state) => {
      const kept = Object.entries(state.wslHostStatuses).filter(
        ([id]) => !environmentIds.includes(id)
      )
      return kept.length === Object.keys(state.wslHostStatuses).length
        ? state
        : { wslHostStatuses: Object.fromEntries(kept) }
    })
})
