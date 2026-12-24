import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { wslMovedChatPinnedFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-drive-refresh'

/** First pin wins: resolving workspace settings again must not silently move an existing conversation. */
export function pinAgentSessionRecordLaunchDirectory(
  record: AgentSessionRecord,
  launchDirectory: string,
  now: number
): AgentSessionRecord {
  if (record.launchDirectory !== undefined) {
    return record
  }
  return { ...record, launchDirectory, updatedAt: now }
}

/** Floating chats pin their folder because settings can move it; a chat adopted from a sub-folder
 *  pins that folder. Other chats resolve their workspace id. Moved to WSL, a pin on a drive letter
 *  that may lead elsewhere now reads as its share. */
export function agentSessionPinnedLaunchDirectory(
  record: Pick<AgentSessionRecord, 'launchDirectory' | 'location'>
): string | undefined {
  const { launchDirectory, location } = record
  return launchDirectory && location.executionHostId === LOCAL_EXECUTION_HOST_ID
    ? wslMovedChatPinnedFolder(location.workspaceId, launchDirectory)
    : launchDirectory
}
