import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { agentSessionPinnedLaunchDirectory } from './agent-session-record-launch-directory'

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
    throw new Error(`${blocked.distro} is ${blocked.state}, so the chat's folder was not read`)
  }
  return folder
}
