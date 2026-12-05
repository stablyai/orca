// Host-side synchronous O(1)-per-hop lookup of where a workspace sits relative to bots.
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import {
  botWorkspacePlace,
  isCrossStoreParentBotOwned,
  type BotWorkspacePlace
} from '../../shared/bots/bot-spawned-agent-mute'
import {
  folderWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../shared/bot-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

const REMOTE_BOT_HOME = '\0remote-bot-home'

export type BotWorkspacePlaceStore = {
  getSettings?: () => { botsEnabled?: boolean } | undefined
  getBots?: () => readonly Pick<Bot, 'folderWorkspaceId'>[]
  getFolderWorkspace?: (id: string) => Pick<FolderWorkspace, 'id' | 'isArchived'> | undefined
  getFolderWorkspaces?: () => readonly Pick<FolderWorkspace, 'id' | 'isArchived'>[]
  getWorktreeMeta?: (id: string) => Pick<WorktreeMeta, 'instanceId'> | undefined
  peekWorktreeMetaForHost?: (
    id: string,
    executionHostId: ExecutionHostId
  ) => Pick<WorktreeMeta, 'instanceId'> | undefined
} & Partial<
  Pick<
    RuntimeStore,
    | 'getWorktreeLineage'
    | 'getAllWorktreeLineage'
    | 'getWorkspaceLineage'
    | 'getAllWorkspaceLineage'
    | 'getCrossStoreWorkspaceLineage'
    | 'getAllCrossStoreWorkspaceLineage'
  >
>

/** Where a workspace sits among this host's bots (or a paired host's bot via cross-store lineage). */
export function readHostBotWorkspacePlace(
  store: BotWorkspacePlaceStore | null | undefined,
  workspaceId: string,
  executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  readExtraHomeFolderIds?: () => readonly string[]
): BotWorkspacePlace {
  if (!store || store.getSettings?.()?.botsEnabled === false) {
    return null
  }
  const homes = new Set<string>()
  for (const bot of store.getBots?.() ?? []) {
    homes.add(folderWorkspaceKey(bot.folderWorkspaceId))
  }
  if (readExtraHomeFolderIds) {
    for (const folderId of readExtraHomeFolderIds()) {
      homes.add(folderWorkspaceKey(folderId))
    }
  }
  const startScope = parseWorkspaceKey(workspaceId)
  const startKey: WorkspaceKey =
    startScope?.type === 'folder'
      ? folderWorkspaceKey(startScope.folderWorkspaceId)
      : worktreeWorkspaceKey(workspaceId)
  if (homes.has(startKey)) {
    return 'home'
  }
  homes.add(REMOTE_BOT_HOME)

  let activeFolderIds: Set<string> | null | undefined
  const isActiveFolder = (folderId: string): boolean => {
    if (store.getFolderWorkspace) {
      const folder = store.getFolderWorkspace(folderId)
      return folder !== undefined && !folder.isArchived
    }
    if (activeFolderIds === undefined) {
      const folders = store.getFolderWorkspaces?.()
      activeFolderIds = folders
        ? new Set(folders.filter((folder) => !folder.isArchived).map((folder) => folder.id))
        : null
    }
    return activeFolderIds === null || activeFolderIds.has(folderId)
  }

  const instanceIdOf = (worktreeId: string): string | undefined =>
    store.peekWorktreeMetaForHost
      ? store.peekWorktreeMetaForHost(worktreeId, executionHostId)?.instanceId
      : store.getWorktreeMeta?.(worktreeId)?.instanceId

  const readWorktreeEdge = (worktreeId: string) =>
    store.getWorktreeLineage
      ? store.getWorktreeLineage(worktreeId)
      : store.getAllWorktreeLineage?.()[worktreeId]
  const readWorkspaceEdge = (workspaceKey: WorkspaceKey) =>
    store.getWorkspaceLineage
      ? store.getWorkspaceLineage(workspaceKey)
      : store.getAllWorkspaceLineage?.()[workspaceKey]
  const readCrossStoreEdge = (workspaceKey: WorkspaceKey) =>
    store.getCrossStoreWorkspaceLineage
      ? store.getCrossStoreWorkspaceLineage(workspaceKey)
      : store.getAllCrossStoreWorkspaceLineage?.()[workspaceKey]

  const parentOf = (key: string): string | undefined => {
    const scope = parseWorkspaceKey(key)
    if (!scope) {
      return undefined
    }
    const workspaceKey: WorkspaceKey =
      scope.type === 'folder'
        ? folderWorkspaceKey(scope.folderWorkspaceId)
        : worktreeWorkspaceKey(scope.worktreeId)
    let resolvedChildInstanceId: string | undefined
    let childInstanceRead = false
    const readChildInstanceId = (): string | undefined => {
      if (!childInstanceRead) {
        childInstanceRead = true
        resolvedChildInstanceId =
          scope.type === 'folder' ? scope.folderWorkspaceId : instanceIdOf(scope.worktreeId)
      }
      return resolvedChildInstanceId
    }

    if (scope.type === 'worktree') {
      const wtEdge = readWorktreeEdge(scope.worktreeId)
      if (
        wtEdge &&
        (!wtEdge.worktreeInstanceId || wtEdge.worktreeInstanceId === readChildInstanceId())
      ) {
        if (
          !wtEdge.parentWorktreeInstanceId ||
          wtEdge.parentWorktreeInstanceId === instanceIdOf(wtEdge.parentWorktreeId)
        ) {
          return worktreeWorkspaceKey(wtEdge.parentWorktreeId)
        }
      }
    }

    const wsEdge = readWorkspaceEdge(workspaceKey)
    if (wsEdge && (!wsEdge.childInstanceId || wsEdge.childInstanceId === readChildInstanceId())) {
      const parentScope = parseWorkspaceKey(wsEdge.parentWorkspaceKey)
      if (
        parentScope?.type === 'folder' &&
        (!wsEdge.parentInstanceId || wsEdge.parentInstanceId === parentScope.folderWorkspaceId) &&
        isActiveFolder(parentScope.folderWorkspaceId)
      ) {
        return wsEdge.parentWorkspaceKey
      }
      if (parentScope?.type === 'worktree') {
        if (
          !wsEdge.parentInstanceId ||
          wsEdge.parentInstanceId === instanceIdOf(parentScope.worktreeId)
        ) {
          return wsEdge.parentWorkspaceKey
        }
      }
    }

    const csEdge = readCrossStoreEdge(workspaceKey)
    if (
      csEdge &&
      (scope.type === 'folder' || csEdge.childInstanceId === readChildInstanceId()) &&
      isCrossStoreParentBotOwned(csEdge)
    ) {
      return REMOTE_BOT_HOME
    }
    return undefined
  }

  return botWorkspacePlace(startKey, parentOf, homes)
}
