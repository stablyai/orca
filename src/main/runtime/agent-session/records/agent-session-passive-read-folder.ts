import { stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { runAsWslMovedChat } from '../../../wsl/host-lifecycle/wsl-moved-chat-scope'
import { agentSessionPinnedLaunchDirectory } from './agent-session-record-launch-directory'

/** The chat's folder is in a distro that isn't running, so nothing read it. */
export class ChatFolderAsleepError extends Error {}

/** A resting chat's folder for a read nobody asked for; throws rather than boot a stopped distro. */
export async function chatPassiveReadFolder(
  record: Pick<AgentSessionRecord, 'launchDirectory' | 'location'>,
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
): Promise<string> {
  const folder =
    agentSessionPinnedLaunchDirectory(record) ??
    (await resolveWorkspacePath(record.location.workspaceId))
  const blocked = await runAsWslMovedChat(record.location, () => blockedWslDistroForPath(folder))
  if (blocked) {
    throw new ChatFolderAsleepError(
      `${blocked.distro} is ${blocked.state}, so the chat's folder was not read`
    )
  }
  return folder
}

/** Whether a turn nobody asked for would boot the stopped distro this chat runs in. */
export async function isChatDistroAsleep(
  record: Pick<AgentSessionRecord, 'launchDirectory' | 'location'>,
  resolveWorkspacePath?: (workspaceId: string) => Promise<string>
): Promise<boolean> {
  if (process.platform !== 'win32') {
    return false
  }
  const { workspaceId, wslDistro } = record.location
  const launchDirectory =
    record.launchDirectory ??
    // A stopped distro can fail the lookup; the id still names the folder.
    (await resolveWorkspacePath?.(workspaceId).catch(() => undefined)) ??
    splitWorktreeIdForFilesystem(workspaceId)?.worktreePath
  // Read as a pin, so a moved chat's drive letter that leads elsewhere now counts as its share.
  const folder = agentSessionPinnedLaunchDirectory({ ...record, launchDirectory }) ?? ''
  const blocked = await runAsWslMovedChat(record.location, () =>
    blockedWslDistroForPath(folder, wslDistro)
  )
  return blocked !== null
}

/** Whether a chat's folder is still there. */
export async function isChatFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    // Only absence means the folder is gone; a permission or I/O failure is reported as itself.
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}
