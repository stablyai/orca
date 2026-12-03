import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { adoptedSourceFolder } from '../../../native-chat/agent-session-journal/history-import/adopted-transcript-source'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { configuredCodexServerSocket } from '../../app-server/shared-servers/codex-external-server'
import { sharedCodexServerPool } from '../../app-server/shared-servers/codex-shared-server-pool'

export function externalCodexHistorySocket(
  agent: string,
  location: AgentSessionExecutionLocation,
  settings: Partial<
    Pick<
      GlobalSettings,
      'agentCmdOverrides' | 'activeCodexManagedAccountId' | 'activeCodexManagedAccountIdsByRuntime'
    >
  >
): string | null {
  if (
    agent !== 'codex' ||
    location.executionHostId !== 'local' ||
    location.wslDistro ||
    settings.agentCmdOverrides?.codex?.trim() ||
    normalizeCodexRuntimeSelection(settings).host
  ) {
    return null
  }
  return configuredCodexServerSocket()
}

/** Use the provider's folder, just as local adoption uses the transcript's recorded folder. */
export async function externalCodexHistoryForResume(
  agent: string,
  location: AgentSessionExecutionLocation,
  settings: Parameters<typeof externalCodexHistorySocket>[2],
  threadId: string | undefined,
  workspace: string
) {
  const socket = threadId && externalCodexHistorySocket(agent, location, settings)
  if (!socket || !threadId) {
    return null
  }
  const reply = readRecord(
    await sharedCodexServerPool().readExternal(socket, 'thread/read', {
      threadId,
      includeTurns: false
    })
  )
  const thread = readRecord(reply.thread)
  if (thread.id !== threadId || typeof thread.cwd !== 'string') {
    throw agentSessionRefusalError('agent_session_identity_required', {
      reason: 'transcriptNotFound'
    })
  }
  const folder = await adoptedSourceFolder(workspace, thread.cwd, undefined, 'codex')
  if (!folder) {
    throw agentSessionRefusalError('agent_session_identity_required', {
      reason: 'transcriptUnreadable',
      otherFolder: true
    })
  }
  return {
    hostLaunchDirectory: folder,
    adopt: {
      providerHandle: codexProviderHandle(threadId),
      externalCodex: true as const,
      conversationName: typeof thread.name === 'string' ? thread.name : undefined
    }
  }
}
