import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type {
  ArchiveHookOverride,
  ArchiveHookSkipped
} from '../../../shared/worktree/removal/archive-hook-removal-gate'
import type { FolderWorkspacePathStatusRequest } from '../../../shared/folder-workspaces/folder-workspace-path-status'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { assertFolderWorkspacePinUpdates } from '../../providers/accounts/workspace-account-pin'
import { notifyReposChanged } from '../../runtime/events/repos-changed-notification'
import {
  FolderWorkspaceCreateArgs,
  FolderWorkspacePathStatusArgs,
  FolderWorkspaceDeleteArgs,
  FolderWorkspaceGetArgs,
  FolderWorkspaceUpdateArgs,
  parseProjectGroupIpcArgs
} from './repo-ipc-arg-schemas'
import {
  visibleFolderWorkspace,
  visibleFolderWorkspaces
} from '../../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import {
  isLocalWslMoveRow,
  shouldDropWslMoveProjectUpdate
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'

export function registerFolderWorkspaceHandlers(
  mainWindow: BrowserWindow | null,
  store: Store,
  runtime: Pick<OrcaRuntimeService, 'deleteFolderWorkspace' | 'createFolderWorkspace'> & {
    parts: { orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDb'> }
  },
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('folderWorkspaces:list', (): FolderWorkspace[] => visibleFolderWorkspaces(store))

  ipc.handle('folderWorkspaces:get', (_event, rawArgs: unknown): FolderWorkspace | null => {
    const args = parseProjectGroupIpcArgs(
      FolderWorkspaceGetArgs,
      rawArgs,
      'invalid_folder_workspace_get_args'
    )
    return visibleFolderWorkspace(store, args.folderWorkspaceId)
  })

  ipc.handle('folderWorkspaces:getPathStatus', async (_event, rawArgs: unknown) => {
    const args = parseProjectGroupIpcArgs(
      FolderWorkspacePathStatusArgs,
      rawArgs,
      'invalid_folder_workspace_path_status_args'
    ) as FolderWorkspacePathStatusRequest
    const { getFolderWorkspacePathStatus } =
      await import('../../project-groups/folder-workspace-path-status')
    return getFolderWorkspacePathStatus(store, args)
  })

  ipc.handle('folderWorkspaces:create', async (_event, rawArgs: unknown) => {
    const args = parseProjectGroupIpcArgs(
      FolderWorkspaceCreateArgs,
      rawArgs,
      'invalid_folder_workspace_create_args'
    )
    return runtime.createFolderWorkspace({
      ...args,
      rendererOwnsSetup: true,
      creatorProvenance: { kind: 'host' }
    })
  })

  ipc.handle(
    'folderWorkspaces:update',
    async (_event, rawArgs: unknown): Promise<FolderWorkspace | null> => {
      const args = parseProjectGroupIpcArgs(
        FolderWorkspaceUpdateArgs,
        rawArgs,
        'invalid_folder_workspace_update_args'
      )
      const existing = store.getFolderWorkspace(args.folderWorkspaceId)
      const ref = { folderWorkspaceId: args.folderWorkspaceId }
      if (
        existing &&
        isLocalWslMoveRow(existing) &&
        shouldDropWslMoveProjectUpdate(store, ref, args.updates)
      ) {
        return existing
      }
      if (
        typeof args.updates.folderPath === 'string' &&
        args.updates.folderPath.trim().length > 0
      ) {
        const workspace = store.getFolderWorkspace(args.folderWorkspaceId)
        if (!workspace) {
          return null
        }
        const projectGroups = store.getProjectGroups()
        const { assertFolderWorkspacePathUsable, getFolderWorkspacePathStatusForPath } =
          await import('../../project-groups/folder-workspace-path-status')
        const status = await getFolderWorkspacePathStatusForPath({
          folderPath: args.updates.folderPath,
          projectGroupId: workspace.projectGroupId,
          connectionId:
            workspace.connectionId ??
            projectGroups.find((entry) => entry.id === workspace.projectGroupId)?.connectionId ??
            null,
          projectGroups,
          repos: store.getRepos()
        })
        assertFolderWorkspacePathUsable(status)
      }
      // Same write contract as the runtime's, judged after the path check's await.
      const current = store.getFolderWorkspace(args.folderWorkspaceId)
      assertFolderWorkspacePinUpdates(current, store.getProjectGroups(), args.updates)
      const updated = store.updateFolderWorkspace(args.folderWorkspaceId, args.updates)
      if (updated) {
        notifyReposChanged(mainWindow, {
          folderUnreadOnly:
            args.updates.isUnread !== undefined && Object.keys(args.updates).length === 1
        })
      }
      return updated
    }
  )

  ipc.handle(
    'folderWorkspaces:delete',
    async (
      _event,
      rawArgs: unknown
    ): Promise<{
      deleted: boolean
      archiveHookOverride?: ArchiveHookOverride
      archiveHookSkipped?: ArchiveHookSkipped
    }> => {
      const args = parseProjectGroupIpcArgs(
        FolderWorkspaceDeleteArgs,
        rawArgs,
        'invalid_folder_workspace_delete_args'
      )
      // Runtime owns teardown of PTYs, browsers and sessions, plus success notifications.
      const { assertNotBotGroupHomeFolderWorkspace } =
        await import('../../bots/groups/bot-group-runtime')
      assertNotBotGroupHomeFolderWorkspace(runtime.parts.orchestration, args.folderWorkspaceId)
      return runtime.deleteFolderWorkspace(args.folderWorkspaceId, args)
    }
  )
}
