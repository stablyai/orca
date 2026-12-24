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

/** `moved` with the chats this computer keeps, so the window can hide the host's dead copies. */
export async function withLocalWslMovedChatIds(
  moved: readonly WslMovedProject[],
  listSavedChats: () => Promise<readonly SavedChat[]>
): Promise<WslMovedProject[]> {
  const chats = await withTimeout(
    listSavedChats().catch((error) => {
      console.warn('[wsl-move] Could not list the moved projects’ chats:', error)
      return []
    }),
    SAVED_CHATS_TIMEOUT_MS,
    []
  )
  const idsByProject = new Map<WslMovedProject, string[]>()
  for (const { sessionId, location } of chats) {
    const project =
      location.executionHostId === LOCAL_EXECUTION_HOST_ID
        ? movedProjectOfLocalChat(moved, location.workspaceId)
        : null
    if (project) {
      idsByProject.set(project, [...(idsByProject.get(project) ?? []), sessionId])
    }
  }
  return moved.map((project) => {
    const localChatIds = idsByProject.get(project)
    return localChatIds ? { ...project, localChatIds } : project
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
