import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { wslMoveProjectRefForWorkspace } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  wslBridgeHoldProjectRoots,
  type WslBridgeHoldCatalog
} from './wsl-bridge-hold-project-roots'
import {
  runAsWslBridgeChat,
  wslBridgeOffline,
  wslBridgeOfflineProjectRoots
} from './wsl-bridge-offline'

let catalog: WslBridgeHoldCatalog | null = null

export function setWslMovedChatCatalog(store: WslBridgeHoldCatalog | null): void {
  catalog = store
}

/**
 * Runs one chat's own work. A moved project's chats stay in its old folder, so while the bridge is
 * offline their work still reaches that project's folders, and no other project's.
 */
export function runAsWslMovedChat<T>(
  location: Pick<AgentSessionRecord['location'], 'executionHostId' | 'workspaceId'> | undefined,
  work: () => T
): T {
  const store = catalog
  const ref =
    location?.executionHostId === LOCAL_EXECUTION_HOST_ID
      ? wslMoveProjectRefForWorkspace(location.workspaceId)
      : null
  if (!store || !ref || !wslBridgeOffline()) {
    return work()
  }
  const own = {
    getRepos: () =>
      'repoId' in ref ? store.getRepos().filter((repo) => repo.id === ref.repoId) : [],
    getFolderWorkspaces: () =>
      'repoId' in ref
        ? []
        : store.getFolderWorkspaces().filter((folder) => folder.id === ref.folderWorkspaceId),
    getAllWorktreeMeta: () => store.getAllWorktreeMeta()
  }
  return runAsWslBridgeChat(
    {
      own: () => wslBridgeOfflineProjectRoots(own),
      // Read live: an undone move or an unreadable journal puts the project back among these.
      unmoved: () => wslBridgeHoldProjectRoots(store)
    },
    work
  )
}
