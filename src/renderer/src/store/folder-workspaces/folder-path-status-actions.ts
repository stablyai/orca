import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { RepoSlice } from '../repos/repo-state'
import {
  getFolderWorkspaceStatusRequestSnapshot,
  getFreshFolderWorkspacePathStatusFromCache
} from './folder-path-status'
import {
  getFolderWorkspacePathStatusScopeKey,
  getPathStatusOwnerCachePrefix
} from './folder-workspace-routing'
import { readFolderWorkspacePathStatus } from './folder-workspace-path-status-read'

export function createFolderPathStatusActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<
  RepoSlice,
  | 'getFolderWorkspacePathStatusCacheKey'
  | 'getFreshFolderWorkspacePathStatus'
  | 'fetchFolderWorkspacePathStatus'
> {
  return {
    getFolderWorkspacePathStatusCacheKey: (request, options) =>
      `${getPathStatusOwnerCachePrefix(options)}:${getFolderWorkspacePathStatusScopeKey(request)}`,

    getFreshFolderWorkspacePathStatus: (request, options) => {
      const state = get()
      const cacheKey = get().getFolderWorkspacePathStatusCacheKey(request, options)
      const cached = state.folderWorkspacePathStatuses[cacheKey]
      const requestSnapshot = getFolderWorkspaceStatusRequestSnapshot(state, request, options)
      return getFreshFolderWorkspacePathStatusFromCache({ entry: cached, requestSnapshot })
    },

    fetchFolderWorkspacePathStatus: async (request, options) => {
      const cacheKey = get().getFolderWorkspacePathStatusCacheKey(request, options)
      const requestSnapshot = getFolderWorkspaceStatusRequestSnapshot(get(), request, options)
      const cached = get().folderWorkspacePathStatuses[cacheKey]
      const freshCachedStatus = getFreshFolderWorkspacePathStatusFromCache({
        entry: cached,
        requestSnapshot
      })
      if (!options.force && freshCachedStatus) {
        return freshCachedStatus
      }
      try {
        const status = await readFolderWorkspacePathStatus(request, options.runtimeEnvironmentId)
        set((state) => ({
          folderWorkspacePathStatuses:
            requestSnapshot !== null &&
            getFolderWorkspaceStatusRequestSnapshot(state, request, options) === requestSnapshot
              ? {
                  ...state.folderWorkspacePathStatuses,
                  [cacheKey]: { status, checkedAt: Date.now(), requestSnapshot }
                }
              : state.folderWorkspacePathStatuses
        }))
        return status
      } catch (err) {
        console.error('Failed to fetch folder workspace path status:', err)
        return null
      }
    }
  }
}
