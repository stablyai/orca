import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  wslMovedRepoOfLocalWorktree,
  type WslMovedProject
} from '../../../../shared/wsl-move/wsl-moved-project'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

type SavedChat = {
  sessionId: string
  location: { executionHostId: ExecutionHostId; workspaceId: string }
}

// The window's startup waits on this list; a slow store costs only the ids, not the start.
const SAVED_CHATS_TIMEOUT_MS = 5_000
const NO_CHATS = { saved: [], deletedIds: [] }

/**
 * `moved` with the chats this computer keeps, so the window can hide the host's dead copies. A
 * chat deleted here keeps no workspace, so any one project carries those ids: the window reads
 * every project's ids as one set.
 */
export async function withLocalWslMovedChatIds(
  moved: readonly WslMovedProject[],
  listSavedChats: () => Promise<{ saved: readonly SavedChat[]; deletedIds: readonly string[] }>
): Promise<WslMovedProject[]> {
  const { saved, deletedIds } = await withTimeout(
    listSavedChats().catch((error) => {
      console.warn('[wsl-move] Could not list the moved projects’ chats:', error)
      return NO_CHATS
    }),
    SAVED_CHATS_TIMEOUT_MS,
    NO_CHATS
  )
  const idsByProject = new Map<WslMovedProject, string[]>()
  for (const { sessionId, location } of saved) {
    const project =
      location.executionHostId === LOCAL_EXECUTION_HOST_ID
        ? movedProjectOfLocalChat(moved, location.workspaceId)
        : null
    if (project) {
      idsByProject.set(project, [...(idsByProject.get(project) ?? []), sessionId])
    }
  }
  return moved.map((project, index) => {
    const localChatIds = [...(idsByProject.get(project) ?? []), ...(index === 0 ? deletedIds : [])]
    return localChatIds.length > 0 ? { ...project, localChatIds } : project
  })
}

function movedProjectOfLocalChat(
  moved: readonly WslMovedProject[],
  workspaceId: string
): WslMovedProject | null {
  const scope = parseWorkspaceKey(workspaceId)
  return scope?.type === 'folder'
    ? (moved.find(({ kind, id }) => kind === 'folder' && id === scope.folderWorkspaceId) ?? null)
    : wslMovedRepoOfLocalWorktree(moved, workspaceId)
}
