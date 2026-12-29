import type { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../shared/folder-workspaces/folder-workspace-host-id'
import { getProjectGroupSubtreeIds } from '../../../shared/project/groups/project-groups'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { ProjectGroupHooksCheck } from '../../../shared/rpc-contract/projects/repo-params'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { ChatTabsPart } from '../../runtime/session-tabs/chat/chat-tabs-part'
import type { SessionTabListsPart } from '../../runtime/session-tabs/publication/session-tab-lists-part'
import type { RuntimeWindowPart } from '../../runtime/window-ownership/runtime-window-part'
import type { RuntimeWorkspacesPart } from '../../runtime/workspaces/runtime-workspaces-part'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RepoHostTarget } from '../../../shared/repository/repo-host-identity'
import type {
  NestedRepoScanResult,
  ProjectGroup
} from '../../../shared/project/groups/project-group-types'
import { broadcastToFullWindowsOrFallback } from '../../host/full-window-broadcast-port'
import { notifyReposChanged } from '../../runtime/events/repos-changed-notification'
import {
  ProjectGroupCancelNestedScanArgs,
  ProjectGroupCreateArgs,
  ProjectGroupMoveProjectArgs,
  ProjectGroupScanNestedArgs,
  ProjectGroupSelectorArgs,
  ProjectGroupUpdateArgs,
  ProjectGroupUpdateManyArgs,
  parseProjectGroupIpcArgs
} from './repo-ipc-arg-schemas'
import {
  assertWslMoveProjectWritable,
  assertWslMoveRepoWritable
} from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { activeNestedRepoScans, runNestedRepoScanForIpc } from './nested-repo-scan-ipc'
import { runtimeVisibleProjectGroups } from '../../runtime/workspaces/catalog/runtime-visible-catalog'
import {
  projectMemberCount,
  trackMultiRepoProjectChanged
} from '../../telemetry/multi-repo-project-telemetry'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'

type NestedRepoScanIpcModule = {
  activeNestedRepoScans: typeof activeNestedRepoScans
  runNestedRepoScanForIpc: typeof runNestedRepoScanForIpc
}

const loadNestedRepoScanModule = memoizeSuccessfulLoad(
  (): Promise<NestedRepoScanIpcModule> => import('./nested-repo-scan-ipc')
)

export function registerProjectGroupHandlers(
  mainWindow: BrowserWindow | null,
  store: Store,
  runtime: Pick<OrcaRuntimeService, 'checkProjectGroupHooks'> & {
    readonly parts: {
      readonly catalog: Pick<
        WorkspaceLookupsPart,
        'invalidateResolvedWorktreeCache' | 'invalidateWorktreeScanCacheForRepo'
      >
      readonly chats: {
        readonly workspaceChatRecords: Pick<
          ChatTabsPart['workspaceChatRecords'],
          'assertWritable' | 'rekeyMigrated'
        >
      }
      readonly tabs: Pick<SessionTabListsPart, 'migrateClientSessionTabSelections'>
      readonly workspaces: Pick<RuntimeWorkspacesPart, 'assertNoLiveChildWorker'>
      readonly window: {
        readonly windowOwnership: Pick<
          RuntimeWindowPart['windowOwnership'],
          'migrateLocalWorktreeIds'
        >
      }
    }
  },
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('projectGroups:checkHooks', (_event, rawArgs: unknown) => {
    const args = parseProjectGroupIpcArgs(
      ProjectGroupHooksCheck,
      rawArgs,
      'invalid_project_group_hooks_check_args'
    )
    return runtime.checkProjectGroupHooks(args.groupId, { background: args.background })
  })
  ipc.handle('projectGroups:list', () => runtimeVisibleProjectGroups(store))

  ipc.handle('projectGroups:create', (_event, rawArgs: unknown): ProjectGroup => {
    const args = parseProjectGroupIpcArgs(
      ProjectGroupCreateArgs,
      rawArgs,
      'invalid_project_group_create_args'
    )
    const group = store.createProjectGroup({
      name: args.name,
      parentPath: args.parentPath ?? null,
      connectionId: args.connectionId ?? null,
      parentGroupId: args.parentGroupId ?? null,
      createdFrom: args.createdFrom ?? 'manual'
    })
    notifyReposChanged(mainWindow)
    return group
  })

  ipc.handle('projectGroups:update', (_event, rawArgs: unknown): ProjectGroup | null => {
    const args = parseProjectGroupIpcArgs(
      ProjectGroupUpdateArgs,
      rawArgs,
      'invalid_project_group_update_args'
    )
    const updated = store.updateProjectGroup(args.groupId, args.updates)
    if (updated) {
      notifyReposChanged(mainWindow)
    }
    return updated
  })

  ipc.handle('projectGroups:updateMany', (_event, rawArgs: unknown): ProjectGroup[] | null => {
    const args = parseProjectGroupIpcArgs(
      ProjectGroupUpdateManyArgs,
      rawArgs,
      'invalid_project_group_update_many_args'
    )
    const updated = store.updateProjectGroups(args.mutations)
    if (updated?.length) {
      notifyReposChanged(mainWindow)
    }
    return updated
  })

  ipc.handle('projectGroups:delete', (_event, rawArgs: unknown): boolean => {
    const args = parseProjectGroupIpcArgs(
      ProjectGroupSelectorArgs,
      rawArgs,
      'invalid_project_group_delete_args'
    )
    const deletedGroups = getProjectGroupSubtreeIds(store.getProjectGroups(), args.groupId)
    const folderIds = store
      .getFolderWorkspaces()
      .filter((f) => deletedGroups.has(f.projectGroupId))
      .map((f) => folderWorkspaceKey(f.id))
    if (folderIds.length > 0) {
      runtime.parts.workspaces.assertNoLiveChildWorker(folderIds)
    }
    const deleted = store.deleteProjectGroup(args.groupId)
    if (deleted) {
      notifyReposChanged(mainWindow)
    }
    return deleted
  })

  ipc.handle(
    'projectGroups:upgradeToMultiRepoProject',
    async (
      _event,
      rawArgs: unknown
    ): Promise<{
      upgraded: boolean
      projectId?: string
      repoId?: string
      migratedWorktreeIds?: readonly (readonly [string, string])[]
      sessionRekeyFailed?: boolean
    }> => {
      const args = parseProjectGroupIpcArgs(
        ProjectGroupSelectorArgs,
        rawArgs,
        'invalid_project_group_upgrade_args'
      )
      const groups = store.getProjectGroups()
      const localGroups = groups.filter(
        (entry) => !entry.connectionId && getRepoExecutionHostId(entry) === LOCAL_EXECUTION_HOST_ID
      )
      const groupSubtree = getProjectGroupSubtreeIds(localGroups, args.groupId)
      const hasLocalFolderWorkspaces = store
        .getFolderWorkspaces()
        .some(
          (workspace) =>
            groupSubtree.has(workspace.projectGroupId) &&
            getFolderWorkspaceHostId(workspace, groups) === LOCAL_EXECUTION_HOST_ID
        )
      if (hasLocalFolderWorkspaces) {
        await runtime.parts.chats.workspaceChatRecords.assertWritable()
      }
      const beforeCounts = new Map(
        store.getProjects().map((entry) => [entry.id, projectMemberCount(entry)])
      )
      const result = store.parts.projects.upgradeProjectGroupToMultiRepoProject({
        groupId: args.groupId
      })
      if (!result.upgraded) {
        return result
      }
      if (result.projectId) {
        const upgradedProject = store.getProjects().find((entry) => entry.id === result.projectId)
        trackMultiRepoProjectChanged(
          'group_upgraded',
          beforeCounts.get(result.projectId) ?? 0,
          projectMemberCount(upgradedProject)
        )
      }
      let sessionRekeyFailed = false
      try {
        runtime.parts.catalog.invalidateResolvedWorktreeCache()
        if (result.repoId) {
          runtime.parts.catalog.invalidateWorktreeScanCacheForRepo(result.repoId)
        }
        if (result.migratedWorktreeIds?.length) {
          // Remap main-owned window claims and views synchronously before layout flushes or catalog refreshes publish.
          runtime.parts.window.windowOwnership.migrateLocalWorktreeIds(result.migratedWorktreeIds)
          runtime.parts.tabs.migrateClientSessionTabSelections(result.migratedWorktreeIds)
          try {
            await store.flushPendingOrThrowAsync({
              drainToStableGeneration: false,
              trackedOnly: true
            })
            const rekey = await runtime.parts.chats.workspaceChatRecords.rekeyMigrated(
              result.migratedWorktreeIds
            )
            sessionRekeyFailed = rekey.incomplete
          } catch (error) {
            // Profile is already upgraded in memory with priorWorktreeIds; return the id pairs so the renderer preserves open tabs and startup reconciliation can retry.
            console.warn(
              '[project-groups] Failed to flush/rekey upgraded workspace sessions:',
              error
            )
            sessionRekeyFailed = true
          }
        }
      } finally {
        notifyReposChanged(mainWindow)
        if (result.repoId) {
          broadcastToFullWindowsOrFallback(mainWindow, 'worktrees:changed', {
            repoId: result.repoId
          })
        }
      }
      return sessionRekeyFailed ? { ...result, sessionRekeyFailed: true } : result
    }
  )

  ipc.handle('projectGroups:moveProject', (_event, rawArgs: unknown): Repo | null => {
    const args = parseProjectGroupIpcArgs(
      ProjectGroupMoveProjectArgs,
      rawArgs,
      'invalid_project_group_move_repo_args'
    )
    const target: RepoHostTarget | undefined = args.hostId
      ? { id: args.projectId, executionHostId: args.hostId }
      : store.getRepo(args.projectId)
    if (!target) {
      assertWslMoveProjectWritable(store, { repoId: args.projectId })
      return null
    }
    // Fence the selected host only; a WSL move must not block its SSH sibling.
    assertWslMoveRepoWritable(store, target)
    const moved = store.moveProjectToGroup(target, args.groupId, args.order)
    if (moved) {
      notifyReposChanged(mainWindow)
    }
    return moved
  })

  ipc.handle(
    'projectGroups:scanNested',
    async (event, rawArgs: unknown): Promise<NestedRepoScanResult> => {
      const args = parseProjectGroupIpcArgs(
        ProjectGroupScanNestedArgs,
        rawArgs,
        'invalid_project_group_scan_nested_args'
      )
      const { runNestedRepoScanForIpc: runScan } = await loadNestedRepoScanModule()
      return runScan(event, args)
    }
  )

  ipc.handle(
    'projectGroups:cancelNestedScan',
    async (_event, rawArgs: unknown): Promise<boolean> => {
      const args = parseProjectGroupIpcArgs(
        ProjectGroupCancelNestedScanArgs,
        rawArgs,
        'invalid_project_group_cancel_nested_scan_args'
      )
      const scanModule = loadNestedRepoScanModule.peek()
      if (!scanModule) {
        return false
      }
      const { activeNestedRepoScans: activeScans } = await scanModule
      const controller = activeScans.get(args.scanId)
      if (!controller) {
        return false
      }
      controller.abort()
      return true
    }
  )
}
