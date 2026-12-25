import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  localWindowsWorktreeRepoId,
  type WslMovedProject
} from '../../../../shared/wsl-move/wsl-moved-project'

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
  if (moved.length === 0) {
    return []
  }
  const chats = await withTimeout(
    listSavedChats().catch((error) => {
      console.warn('[wsl-move] Could not list the moved projects’ chats:', error)
      return []
    }),
    SAVED_CHATS_TIMEOUT_MS,
    []
  )
  let repos: Map<string, WslMovedProject> | undefined
  const idsByProject = new Map<WslMovedProject, string[]>()
  for (const { sessionId, location } of chats) {
    if (location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      continue
    }
    const repoId = localWindowsWorktreeRepoId(location.workspaceId)
    if (repoId === null) {
      continue
    }
    repos ??= indexMovedRepos(moved)
    const project = repos.get(repoId)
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
  return moved.map((project) => {
    const localChatIds = idsByProject.get(project)
    return localChatIds ? { ...project, localChatIds } : project
  })
}

function indexMovedRepos(moved: readonly WslMovedProject[]): Map<string, WslMovedProject> {
  const repos = new Map<string, WslMovedProject>()
  for (const project of moved) {
    if (project.kind === 'repo') {
      const { id } = project
      if (!repos.has(id)) {
        repos.set(id, project)
      }
    }
  }
  return repos
}
