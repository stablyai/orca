import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { defineMethod } from '../../core'
import { guardedWorkspaceRemoval } from './guarded-workspace-removal'
import { resolveRpcWorkspaceCreatorProvenance } from '../../callers/workspace-creator-context'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import { assertNotBotGroupHomeFolderWorkspace } from '../../../../bots/bot-group-runtime'
import {
  FolderWorkspaceCreate,
  FolderWorkspaceDelete,
  FolderWorkspacePathStatus,
  FolderWorkspaceSelector,
  FolderWorkspaceUpdate
} from '../../../../../shared/rpc-contract/workspaces/folder-workspace-params'

export const FOLDER_WORKSPACE_METHODS = [
  defineMethod({
    name: 'folderWorkspace.list',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => ({
      folderWorkspaces: runtime.listVisibleFolderWorkspaces()
    })
  }),
  defineMethod({
    name: 'folderWorkspace.show',
    permission: 'workspace',
    share: 'not-shared',
    params: FolderWorkspaceSelector,
    handler: (params, { runtime }) => ({
      folderWorkspace: runtime.getVisibleFolderWorkspace(params.folderWorkspaceId)
    })
  }),
  defineMethod({
    name: 'folderWorkspace.create',
    permission: 'workspace',
    share: 'not-shared',
    params: FolderWorkspaceCreate,
    handler: async (params, context) => {
      const viewerSupported = terminalImageViewerSupported(context)
      return context.runtime.createFolderWorkspace({
        ...params,
        signal: context.signal,
        creatorProvenance: resolveRpcWorkspaceCreatorProvenance(context),
        ...(viewerSupported !== undefined ? { terminalImageViewerSupported: viewerSupported } : {})
      })
    }
  }),
  defineMethod({
    name: 'folderWorkspace.update',
    permission: 'workspace',
    share: 'not-shared',
    params: FolderWorkspaceUpdate,
    handler: async (params, { runtime }) => ({
      folderWorkspace: await runtime.updateFolderWorkspace(
        params.folderWorkspaceId,
        params.updates,
        { requireUniqueId: params.requireUniqueId }
      )
    })
  }),
  defineMethod({
    name: 'folderWorkspace.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: FolderWorkspaceDelete,
    handler: async (params, context) => {
      const { runtime } = context
      assertNotBotGroupHomeFolderWorkspace(runtime, params.folderWorkspaceId)
      const remove = () =>
        runtime.deleteFolderWorkspace(params.folderWorkspaceId, {
          requireUniqueId: params.requireUniqueId,
          runHooks: params.runHooks,
          allowFailedArchiveHook: params.allowFailedArchiveHook,
          reportDetachedChildren: params.reportDetachedChildren
        })
      return params.guardChildWorkers
        ? guardedWorkspaceRemoval(
            context,
            folderWorkspaceKey(params.folderWorkspaceId),
            undefined,
            params.reportDetachedChildren === true,
            remove
          )
        : remove()
    }
  }),
  defineMethod({
    name: 'folderWorkspace.getPathStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: FolderWorkspacePathStatus,
    handler: async (params, { runtime }) => ({
      status: await runtime.getFolderWorkspacePathStatus(params)
    })
  })
]
