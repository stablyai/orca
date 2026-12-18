import { access, constants, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep, win32 } from 'node:path'
import type { AgentLaunchTarget } from '../../../../shared/agent-launch/contracts/agent-launch-intent'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { AgentLaunchSurfaceUnavailableError } from '../../../agent-launch/agent-launch-surface-refusal'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  isLocalBotHomeDirectory,
  lookupFolderWorkspace
} from '../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'

export function localBotLaunchDirectory(store: RuntimeStore, folderId: string): string | undefined {
  const folder = lookupFolderWorkspace(store, folderId)
  const home = folder && !folder.connectionId ? folder.folderPath : undefined
  return isLocalBotHomeDirectory(home) ? home : undefined
}

export async function canonicalWorkspaceDirectory(
  root: string,
  directory: string
): Promise<string | null> {
  const [base, folder] = await Promise.all([realpath(root), realpath(directory)])
  const rel = relative(base, folder)
  if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    return null
  }
  return (await stat(folder)).isDirectory() ? folder : null
}

/** Check the agent installation in the same directory the chat will use. */
export async function chatSupportDirectory(
  worktree: { path: string; taskFolderRoot?: string | null },
  hostLaunchDirectory?: string
): Promise<string> {
  if (!hostLaunchDirectory) {
    return worktree.path
  }
  const cwd = await canonicalWorkspaceDirectory(
    worktree.taskFolderRoot ?? worktree.path,
    hostLaunchDirectory
  )
  if (!cwd) {
    throw new AgentLaunchSurfaceUnavailableError(
      'The chat folder is no longer inside the workspace.'
    )
  }
  return cwd
}

export async function resolveChatWorkspaceDirectory(
  target: Extract<AgentLaunchTarget, { kind: 'existing' }>,
  cwd: string,
  isBotHome = false
): Promise<string> {
  const root = target.workspacePath
  if (
    !root ||
    !isAbsolute(root) ||
    target.connectionId ||
    isWslUncPath(root) ||
    isFloatingWorkspaceId(target.worktree)
  ) {
    throw new AgentLaunchSurfaceUnavailableError(
      '--cwd requires a workspace on the chat execution host.'
    )
  }
  if (
    !cwd.trim() ||
    win32.parse(cwd).root ||
    cwd.split(/[\\/]/).includes('..') ||
    cwd.includes('\0')
  ) {
    throw new AgentLaunchSurfaceUnavailableError(
      '--cwd must be a workspace-relative path without ".." segments.'
    )
  }
  const folder = await canonicalWorkspaceDirectory(root, join(root, cwd)).catch(() => null)
  if (!folder) {
    throw new AgentLaunchSurfaceUnavailableError(
      '--cwd must name an accessible directory inside the workspace.'
    )
  }
  // A bot reads its identity and memory from the root of its registered home.
  if (isBotHome && folder !== (await realpath(root))) {
    throw new AgentLaunchSurfaceUnavailableError('A bot chat must start in its home folder.')
  }
  if (process.platform !== 'win32') {
    await access(folder, constants.X_OK).catch(() => {
      throw new AgentLaunchSurfaceUnavailableError('Cannot enter the requested chat folder.')
    })
  }
  return folder
}
