/** Local patch (item 188): Matter connection status and actions in the renderer store. */
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { matterStatus as readMatterStatusRemote } from '@/runtime/matter/runtime-matter-client'
import type { MatterSlice } from './matter-slice-contract'

export const createMatterSlice: StateCreator<AppState, [], [], MatterSlice> = (set, get) => ({
  matterStatus: {
    connected: false,
    baseUrl: null,
    workspaceId: null,
    workspaceName: null,
    viewer: null
  },
  matterStatusChecked: false,
  matterStatusContextKey: null,
  checkMatterConnection: async (contextKey = null, force = false) => {
    const existing = get()
    if (
      !force &&
      existing.matterStatusChecked &&
      (contextKey === null || existing.matterStatusContextKey === contextKey)
    ) {
      return
    }
    try {
      const next = await readMatterStatusRemote({ kind: 'local' })
      set({
        matterStatus: next,
        matterStatusChecked: true,
        matterStatusContextKey: contextKey
      })
    } catch {
      set({
        matterStatus: {
          connected: false,
          baseUrl: get().settings?.matterBaseUrl?.trim() || null,
          workspaceId: null,
          workspaceName: null,
          viewer: null
        },
        matterStatusChecked: true,
        matterStatusContextKey: contextKey
      })
    }
  }
})
