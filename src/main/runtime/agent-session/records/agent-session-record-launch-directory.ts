import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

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
 *  pins that folder. Other chats resolve their workspace id. */
export function agentSessionPinnedLaunchDirectory(
  record: Pick<AgentSessionRecord, 'launchDirectory'>
): string | undefined {
  return record.launchDirectory
}

/** A bot home move may rebase only a stopped local chat's exact home pin. */
export function rebaseAgentSessionRecordBotHome(
  record: AgentSessionRecord,
  {
    workspaceId,
    from,
    to,
    now
  }: { workspaceId: string; from: readonly string[]; to: string; now: number }
): AgentSessionRecord {
  if (
    record.location.workspaceId !== workspaceId ||
    record.location.workspaceKind !== 'folder' ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro !== null ||
    record.lease.claimStatus !== 'released' ||
    record.lease.ownerProcess ||
    record.lease.unreconciled ||
    record.providerHandleChain.some((link) => link.origin === 'adopted') ||
    record.launchDirectory === undefined ||
    !from.includes(record.launchDirectory)
  ) {
    throw new Error('Chat home pin changed; the home move needs recovery.')
  }
  return record.launchDirectory === to ? record : { ...record, launchDirectory: to, updatedAt: now }
}
