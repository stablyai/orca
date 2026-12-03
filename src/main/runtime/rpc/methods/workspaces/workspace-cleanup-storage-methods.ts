import {
  WorkspaceCleanupProfileStorageStartParams,
  WorkspaceCleanupTemporaryParams
} from '../../../../../shared/rpc-contract/workspace-cleanup/workspace-cleanup-storage-params'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import {
  startWorkspaceCleanupProfileStorage,
  startWorkspaceCleanupTemporaryStorage,
  workspaceCleanupProfileStorageStatus
} from '../../../../workspaces/cleanup/workspace-cleanup-profile-storage'
import { previewWorkspaceCleanupTemporaryStorage } from '../../../../workspaces/cleanup/workspace-cleanup-temporary-storage'
import { defineMethod } from '../../core'

export const WORKSPACE_CLEANUP_STORAGE_METHODS = [
  defineMethod({
    name: 'workspaceCleanup.profileStorage.temporaryPreview',
    permission: 'workspace',
    params: WorkspaceCleanupTemporaryParams,
    handler: (params, { runtime, signal }) =>
      previewWorkspaceCleanupTemporaryStorage(
        runtime,
        getProfileUserDataPath(),
        params.discardGeneratedOutputs,
        signal
      )
  }),
  defineMethod({
    name: 'workspaceCleanup.profileStorage.temporaryCleanup',
    permission: 'workspace',
    params: WorkspaceCleanupTemporaryParams,
    handler: (params, { runtime }) =>
      startWorkspaceCleanupTemporaryStorage(
        runtime,
        getProfileUserDataPath(),
        params.discardGeneratedOutputs
      )
  }),
  defineMethod({
    name: 'workspaceCleanup.profileStorage.status',
    permission: 'workspace',
    params: null,
    handler: async () => workspaceCleanupProfileStorageStatus(getProfileUserDataPath())
  }),
  defineMethod({
    name: 'workspaceCleanup.profileStorage.start',
    permission: 'workspace',
    params: WorkspaceCleanupProfileStorageStartParams,
    handler: async (params) =>
      startWorkspaceCleanupProfileStorage(getProfileUserDataPath(), params.refresh)
  })
]
