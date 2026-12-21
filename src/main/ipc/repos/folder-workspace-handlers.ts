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
import { notifyReposChanged } from './repos-changed-notification'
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
import { getFolderWorkspaceHostId } from '../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  assertFolderWorkspaceSessionPathRebaseReady,
  rebaseFolderWorkspaceSessionLaunchDirectories
} from '../../runtime/session-tabs/chat/migrated-folder-workspace-rekey'
import { invalidateAuthorizedRootsCache } from '../worktrees/removal/registered-worktree-roots-cache'

export function registerFolderWorkspaceHandlers(
  mainWindow: BrowserWindow | null,
  store: Store,
  runtime: Pick<OrcaRuntimeService, 'deleteFolderWorkspace' | 'createFolderWorkspace'> &
    Partial<Pick<OrcaRuntimeService, 'getExistingOrchestrationDb'>>,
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
      const previousPath = existing?.folderPath
      if (previousPath && args.updates.folderPath && previousPath !== args.updates.folderPath) {
        assertFolderWorkspaceSessionPathRebaseReady()
      }
      const updated = store.updateFolderWorkspace(args.folderWorkspaceId, args.updates)
      if (updated) {
        if (previousPath && previousPath !== updated.folderPath) {
          invalidateAuthorizedRootsCache()
          await rebaseFolderWorkspaceSessionLaunchDirectories({
            folderWorkspaceId: updated.id,
            executionHostId: getFolderWorkspaceHostId(updated, store.getProjectGroups()),
            fromRoot: previousPath,
            toRoot: updated.folderPath
          })
        }
        notifyReposChanged(mainWindow)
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
      const { assertNotBotGroupHomeFolderWorkspace } = await import('../../bots/bot-group-runtime')
      assertNotBotGroupHomeFolderWorkspace(runtime, args.folderWorkspaceId)
      return runtime.deleteFolderWorkspace(args.folderWorkspaceId, args)
    }
  )
}
