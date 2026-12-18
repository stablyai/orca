import { stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import { agentSessionPinnedLaunchDirectory } from '../records/agent-session-record-launch-directory'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { isLocalBotHomeDirectory } from '../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../workspaces/catalog/workspace-selector-candidates'
import { canonicalWorkspaceDirectory } from './chat-workspace-directory'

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

/** Resume and at-rest helpers must both recheck a pin that may now be a symlink. */
export async function existingAgentSessionDirectory(
  deps: Pick<AgentSessionLaunchDirectoryDeps, 'resolveWorkspacePath'>,
  record: AgentSessionRecord
): Promise<string | null> {
  const pinned = agentSessionPinnedLaunchDirectory(record)
  const { workspaceId, workspaceKind } = record.location
  try {
    if (
      pinned !== undefined &&
      !isFloatingWorkspaceId(workspaceId) &&
      !(workspaceKind === 'folder' && isLocalBotHomeDirectory(pinned))
    ) {
      return await canonicalWorkspaceDirectory(await deps.resolveWorkspacePath(workspaceId), pinned)
    }
    const path = pinned ?? (await deps.resolveWorkspacePath(workspaceId))
    return (await stat(path)).isDirectory() ? path : null
  } catch (error) {
    // Only absence means the folder is gone; a permission or I/O failure is reported as itself.
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** Resume a pinned folder (a floating chat's, or a chat's workspace subfolder) and
 * refuse if it disappeared. Unpinned worktree/folder ids resolve by id; legacy unpinned floating
 * records are repaired on launch. */
export async function resolveAgentSessionLaunchDirectory(
  deps: AgentSessionLaunchDirectoryDeps,
  record: AgentSessionRecord
): Promise<string> {
  const pinned = agentSessionPinnedLaunchDirectory(record)
  const { workspaceId, executionHostId } = record.location
  if (pinned !== undefined) {
    const directory = await existingAgentSessionDirectory(deps, record)
    if (directory === null) {
      throw agentSessionLaunchFolderMissing(pinned)
    }
    return directory
  }
  const resolved = await deps.resolveWorkspacePath(workspaceId).catch((error) => {
    // A failed scan can miss a live checkout too, so the saved catalog must also say it is gone.
    throw error instanceof Error &&
      error.message === WORKSPACE_SELECTOR_NOT_FOUND &&
      getStructuredAgentSessionHost()?.deps.isWorkspaceGone?.(workspaceId, executionHostId) === true
      ? agentSessionLaunchFolderMissing(workspaceId)
      : error
  })
  const shouldPin =
    record.launchDirectory === undefined &&
    (isFloatingWorkspaceId(record.location.workspaceId) ||
      (record.location.workspaceKind === 'folder' &&
        record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        record.location.wslDistro === null &&
        isLocalBotHomeDirectory(resolved)))
  if (shouldPin) {
    try {
      await deps.store.pinLaunchDirectory(record.sessionId, resolved)
    } catch (error) {
      // Pin failure cannot block launch; a later launch can retry.
      console.warn('[agent-session] launch directory pin failed', record.sessionId, error)
    }
  }
  return resolved
}
