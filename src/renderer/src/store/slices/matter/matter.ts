/** Local patch (item 188): Matter connection status and actions in the renderer store. */
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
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
  checkMatterConnection: async (force = false) => {
    const contextKey = getProviderRuntimeContextKey(get().settings)
    const existing = get()
    if (!force && existing.matterStatusContextKey === contextKey && existing.matterStatusChecked) {
      return
    }
    try {
      const next = await readMatterStatusRemote(defaultScopeSource(get().settings))
      if (getProviderRuntimeContextKey(get().settings) !== contextKey) {
        return
      }
      set({
        matterStatus: next,
        matterStatusChecked: true,
        matterStatusContextKey: contextKey
      })
    } catch {
      if (getProviderRuntimeContextKey(get().settings) !== contextKey) {
        return
      }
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
