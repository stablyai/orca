import { isConsentDesktop } from '../host-management/agent-cli-consent-desktop'
import { isThreadHomeRequestOrGroup } from '../../../../../shared/folder-workspaces/thread-home'
import { defineMethod } from '../../core'
import { resolveRpcWorkspaceCreatorProvenance } from '../../callers/workspace-creator-context'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import { assertNotBotGroupHomeFolderWorkspace } from '../../../../bots/bot-group-runtime'
import {
  removeAnsweringCallerFirst,
  type BeforeCallerStop
} from '../../../workspaces/removal/reply-before-caller-stop'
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
      if (isThreadHomeRequestOrGroup(params.projectGroupId) && !isConsentDesktop(context)) {
        throw new Error('folder_workspace_project_group_not_found')
      }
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
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind === 'mobile') {
        const workspace = runtime.getVisibleFolderWorkspace(params.folderWorkspaceId)
        if (!workspace || isThreadHomeRequestOrGroup(workspace.projectGroupId)) {
          throw new Error('folder_workspace_not_found')
        }
      }
      assertNotBotGroupHomeFolderWorkspace(runtime, params.folderWorkspaceId)
      const remove = (beforeCallerStop?: BeforeCallerStop) =>
        runtime.deleteFolderWorkspace(params.folderWorkspaceId, {
          requireUniqueId: params.requireUniqueId,
          runHooks: params.runHooks,
          allowFailedArchiveHook: params.allowFailedArchiveHook,
          ...(beforeCallerStop ? { beforeCallerStop } : {})
        })
      const outcome = await removeAnsweringCallerFirst(params, params.folderWorkspaceId, remove)
      return outcome.kind === 'accepted'
        ? { ...outcome.fields, deleted: false, removing: true as const, stopsCaller: true as const }
        : outcome.result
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
