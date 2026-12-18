import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep, win32 } from 'node:path'
import type { AgentLaunchTarget } from '../../../../shared/agent-launch/contracts/agent-launch-intent'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { AgentLaunchSurfaceUnavailableError } from '../../../agent-launch/agent-launch-surface-refusal'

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

export async function resolveChatWorkspaceDirectory(
  target: Extract<AgentLaunchTarget, { kind: 'existing' }>,
  cwd: string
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
  return folder
}
