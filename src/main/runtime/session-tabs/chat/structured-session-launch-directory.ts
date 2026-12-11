import { relativePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isFloatingWorkspaceSelector } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { hasDotPathSegment } from '../../../../shared/agent-task-groups/agent-task-group-folder-path'
import { folderIdOfSelector } from '../../../../shared/workspace/identity/workspace-scope'
import {
  isLocalBotHomeDirectory,
  lookupFolderWorkspace
} from '../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'

/** A floating workspace, or a create that names a folder, runs where this resolves; others need no pin. */
export async function launchDirectoryForCreate(
  input: { worktree: string; launchDirectory?: string },
  resolveWorkspacePath: (worktree: string) => Promise<string>
): Promise<string | undefined> {
  const floating = isFloatingWorkspaceSelector(input.worktree)
  if (!floating && !input.launchDirectory) {
    return undefined
  }
  return launchDirectoryInsideWorkspace(
    await resolveWorkspacePath(input.worktree),
    input.launchDirectory,
    floating
  )
}

/**
 * Where a new chat runs: a floating workspace pins its root; a requested folder (a task group's)
 * must sit inside the workspace, and the workspace root itself needs no pin.
 */
export function launchDirectoryInsideWorkspace(
  workspacePath: string,
  requested: string | undefined,
  floating: boolean
): string | undefined {
  const relative = requested ? relativePathInsideRoot(workspacePath, requested) : ''
  // Why: the containment check compares strings, so `repo/../elsewhere` would pass it.
  if (relative === null || (requested && hasDotPathSegment(requested))) {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'requestMalformed'
    })
  }
  if (relative === '') {
    return floating ? workspacePath : undefined
  }
  return requested
}

/** A local bot's home folder, where its chats run when no requested folder or floating root applies. */
export function localBotHomeLaunchDirectory(
  store: Parameters<typeof lookupFolderWorkspace>[0],
  worktree: string
): string | undefined {
  const folderId = folderIdOfSelector(worktree)
  const folder = folderId ? lookupFolderWorkspace(store, folderId) : undefined
  const home = folder && !folder.connectionId ? folder.folderPath : undefined
  return isLocalBotHomeDirectory(home) ? home : undefined
}
