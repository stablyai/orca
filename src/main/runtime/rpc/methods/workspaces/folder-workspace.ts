import { isAgentCommand } from '../../callers/agent-command'
import { folderArchivePlaces, refuseStartInStoppedDistro } from './agent-start-stopped-distro'
import { isConsentDesktop } from '../host-management/agent-cli-consent-desktop'
import {
  isThreadHomeRequestOrGroup,
  THREAD_HOME_REQUEST
} from '../../../../../shared/folder-workspaces/thread-home'
import { isThreadFolder } from '../../../repositories/thread-home'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { resolveWorkspaceStatusInput } from '#shared/workspace/status/workspace-status-warning'
import { defineMethod, type RpcContext } from '../../core'
import { rememberClientWrite } from '../client-writes/client-write-answers'
import { resolveRpcWorkspaceCreatorProvenance } from '../../callers/workspace-creator-context'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import { assertNotBotGroupHomeFolderWorkspace } from '../../../../bots/groups/bot-group-runtime'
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
import { MEMBER_FILTERED } from '../../callers/rpc-method-callers'
import { folderWorkspaceCreateDedupeOptions } from '../../../workspaces/creation/worktree-create-idempotency'

function assertMobileCanChangeFolder({ runtime, clientKind }: RpcContext, id: string) {
  if (clientKind !== 'mobile') {
    return
  }
  const workspace = runtime.getVisibleFolderWorkspace(id)
  if (
    !workspace ||
    // Older threads share one folder, which a phone can't tell from a thread of its own.
    (isThreadHomeRequestOrGroup(workspace.projectGroupId) &&
      !isThreadFolder(workspace.id, workspace.folderPath))
  ) {
    throw new Error('folder_workspace_not_found')
  }
}

function canStartWithoutProject(context: RpcContext, projectGroupId: string): boolean {
  return (
    isConsentDesktop(context) ||
    (projectGroupId === THREAD_HOME_REQUEST &&
      context.clientKind === 'mobile' &&
      !context.plugin &&
      isPersonCaller(context))
  )
}

export const FOLDER_WORKSPACE_METHODS = [
  defineMethod({
    name: 'folderWorkspace.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: null,
    handler: (_params, { runtime }) => ({
      folderWorkspaces: runtime.listVisibleFolderWorkspaces()
    })
  }),
  defineMethod({
    name: 'folderWorkspace.show',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FolderWorkspaceSelector,
    handler: (params, { runtime }) => ({
      folderWorkspace: runtime.getVisibleFolderWorkspace(params.folderWorkspaceId)
    })
  }),
  defineMethod({
    name: 'folderWorkspace.create',
    permission: 'workspace',
    share: 'not-shared',
    // Also admits agent.launch's create-folder-workspace target; the host checks the group's setup trust itself.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FolderWorkspaceCreate,
    handler: async ({ clientWriteId, ...params }, context) => {
      if (
        isThreadHomeRequestOrGroup(params.projectGroupId) &&
        !canStartWithoutProject(context, params.projectGroupId)
      ) {
        throw new Error('folder_workspace_project_group_not_found')
      }
      const viewerSupported = terminalImageViewerSupported(context)
      const { clientMutationId: _id, clientMutationReplayOnly: _replay, ...createParams } = params
      return rememberClientWrite('folderWorkspace.create', clientWriteId, context, () =>
        context.runtime.parts.workspaceCreation.dedupeFolderWorkspaceCreate(
          folderWorkspaceCreateDedupeOptions(params, context.pairedDeviceId),
          (onWorkspaceCreated) =>
            context.runtime.createFolderWorkspace({
              ...createParams,
              onWorkspaceCreated,
              signal: context.signal,
              creatorProvenance: resolveRpcWorkspaceCreatorProvenance(context),
              ...(viewerSupported !== undefined
                ? { terminalImageViewerSupported: viewerSupported }
                : {})
            }),
          (result) => result.folderWorkspace.id
        )
      )
    }
  }),
  defineMethod({
    name: 'folderWorkspace.update',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: FolderWorkspaceUpdate,
    handler: async (params, context) => {
      const { folderPath, isArchived, workspaceStatus } = params.updates
      if (folderPath !== undefined || isArchived !== undefined) {
        assertMobileCanChangeFolder(context, params.folderWorkspaceId)
      }
      return {
        folderWorkspace: await context.runtime.updateFolderWorkspace(
          params.folderWorkspaceId,
          workspaceStatus === undefined
            ? params.updates
            : {
                ...params.updates,
                workspaceStatus: resolveWorkspaceStatusInput(
                  workspaceStatus,
                  () => context.runtime.parts.commands.getUIState().workspaceStatuses
                )
              },
          { requireUniqueId: params.requireUniqueId }
        )
      }
    }
  }),
  defineMethod({
    name: 'folderWorkspace.delete',
    permission: 'workspace',
    share: 'not-shared',
    // A folder row's Delete removes the Orca workspace on its host, as desktop's Remove Workspace does.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: FolderWorkspaceDelete,
    handler: async (params, context) => {
      const { runtime } = context
      assertMobileCanChangeFolder(context, params.folderWorkspaceId)
      assertNotBotGroupHomeFolderWorkspace(runtime.parts.orchestration, params.folderWorkspaceId)
      if (params.runHooks && (await isAgentCommand(context))) {
        await refuseStartInStoppedDistro('This workspace is in', async () =>
          folderArchivePlaces(runtime, params.folderWorkspaceId)
        )
      }
      const remove = (beforeCallerStop?: BeforeCallerStop) =>
        runtime.deleteFolderWorkspace(params.folderWorkspaceId, {
          requireUniqueId: params.requireUniqueId,
          approvedArchiveHash: params.approvedArchiveHash,
          runHooks: params.runHooks,
          allowFailedArchiveHook: params.allowFailedArchiveHook,
          deletingGroupId: params.deletingGroupId,
          unsavedTextUnasked: true,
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
    callers: { phone: 'refused', teammate: 'refused' },
    params: FolderWorkspacePathStatus,
    handler: async (params, { runtime }) => ({
      status: await runtime.getFolderWorkspacePathStatus(params)
    })
  })
]
