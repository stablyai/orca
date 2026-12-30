import { stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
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
  const blocked = await blockedWslDistroForPath(folder)
  if (blocked) {
    throw new ChatFolderAsleepError(
      `${blocked.distro} is ${blocked.state}, so the chat's folder was not read`
    )
  }
  return folder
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
