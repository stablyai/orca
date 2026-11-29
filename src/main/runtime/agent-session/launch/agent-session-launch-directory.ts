import { stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import { agentSessionPinnedLaunchDirectory } from '../records/agent-session-record-launch-directory'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'

/** Resuming a missing floating launch directory elsewhere would change the conversation. */
export function agentSessionLaunchFolderMissing(
  launchDirectory: string
): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(
    new Error(`the folder this chat ran in no longer exists: ${launchDirectory}`),
    { reason: 'launchFolderMissing' }
  )
}

export type AgentSessionLaunchDirectoryDeps = {
  store: Pick<AgentSessionRecordStore, 'pinLaunchDirectory'>
  /** Absolute path of a workspace on this host, by the workspace's current directory policy. */
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
}

async function isDirectory(path: string): Promise<boolean> {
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

/** Pre-flight check for an explicit local cwd: rejects missing/non-directory/inaccessible folders without waking stopped WSL distros. */
export async function isLocalLaunchDirectoryAccessible(path: string): Promise<boolean> {
  if (await blockedWslDistroForPath(path)) {
    return true
  }
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (isDefinitiveAbsence(error) || code === 'EACCES' || code === 'EPERM') {
      return false
    }
    throw error
  }
}

/** Resume a pinned folder (a floating chat's, or the sub-folder an adopted conversation ran in) and
 * refuse if it disappeared. Unpinned worktree/folder ids resolve by id; legacy unpinned floating
 * records are repaired on launch. */
export async function resolveAgentSessionLaunchDirectory(
  deps: AgentSessionLaunchDirectoryDeps,
  record: AgentSessionRecord
): Promise<string> {
  const pinned = agentSessionPinnedLaunchDirectory(record)
  if (pinned !== undefined) {
    if (!(await isDirectory(pinned))) {
      throw agentSessionLaunchFolderMissing(pinned)
    }
    return pinned
  }
  const resolved = await deps.resolveWorkspacePath(record.location.workspaceId)
  if (isFloatingWorkspaceId(record.location.workspaceId) && record.launchDirectory === undefined) {
    try {
      await deps.store.pinLaunchDirectory(record.sessionId, resolved)
    } catch (error) {
      // Pin failure cannot block launch; a later launch can retry.
      console.warn('[agent-session] launch directory pin failed', record.sessionId, error)
    }
  }
  return resolved
}
