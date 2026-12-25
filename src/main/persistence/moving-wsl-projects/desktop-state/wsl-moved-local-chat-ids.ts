import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  localWindowsWorktreeRepoId,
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
 * `moved` with the chats this computer keeps or deleted, so the window can hide the host's dead
 * copies. A deleted chat names no workspace, and the window reads every project's ids as one set,
 * so the first project carries those.
 */
export async function withLocalWslMovedChatIds(
  moved: readonly WslMovedProject[],
  listSavedChats: () => Promise<{ saved: readonly SavedChat[]; deletedIds: readonly string[] }>
): Promise<WslMovedProject[]> {
  if (moved.length === 0) {
    return []
  }
  const { saved, deletedIds } = await withTimeout(
    listSavedChats().catch((error) => {
      console.warn('[wsl-move] Could not list the moved projects’ chats:', error)
      return NO_CHATS
    }),
    SAVED_CHATS_TIMEOUT_MS,
    NO_CHATS
  )
  let projects: Map<string, WslMovedProject> | undefined
  const idsByProject = new Map<WslMovedProject, string[]>()
  for (const { sessionId, location } of saved) {
    if (location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const key = movedProjectKeyOfLocalChat(location.workspaceId)
    if (key === null) {
      continue
    }
    projects ??= indexMovedProjects(moved)
    const project = projects.get(key)
    if (!project) {
      continue
    }
    const ids = idsByProject.get(project)
    if (ids) {
      ids.push(sessionId)
    } else {
      idsByProject.set(project, [sessionId])
    }
  }
  return moved.map((project, index) => {
    const kept = idsByProject.get(project) ?? []
    const localChatIds = index === 0 ? [...kept, ...deletedIds] : kept
    return localChatIds.length > 0 ? { ...project, localChatIds } : project
  })
}

const movedProjectKey = (kind: WslMovedProject['kind'], id: string): string => `${kind}:${id}`

function movedProjectKeyOfLocalChat(workspaceId: string): string | null {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return movedProjectKey('folder', scope.folderWorkspaceId)
  }
  const repoId = localWindowsWorktreeRepoId(workspaceId)
  return repoId === null ? null : movedProjectKey('repo', repoId)
}

function indexMovedProjects(moved: readonly WslMovedProject[]): Map<string, WslMovedProject> {
  const projects = new Map<string, WslMovedProject>()
  for (const project of moved) {
    const key = movedProjectKey(project.kind, project.id)
    if (!projects.has(key)) {
      projects.set(key, project)
    }
  }
  return projects
}
