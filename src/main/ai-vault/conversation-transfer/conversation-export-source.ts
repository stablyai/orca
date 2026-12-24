import { isAbsolute } from 'node:path'
import { isConversationTransferAgent } from '#shared/ai-vault/contracts/ai-vault-conversation-transfer'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { pendingAgentSessionRewindFork } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionPinnedLaunchDirectory } from '../../runtime/agent-session/records/agent-session-record-launch-directory'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

const UNAVAILABLE = 'This chat has no saved conversation available on this host.'

/** The transcript behind a chat this host runs, resolved from its record. */
export async function findConversationExportSource(sessionId: string) {
  const host = getStructuredAgentSessionHost()
  const record = host?.deps.store.getRecord(sessionId)
  const head = record && agentSessionProviderHandleChainHead(record.providerHandleChain)
  const agent = record?.provider
  if (
    !host ||
    !record ||
    !head ||
    !isConversationTransferAgent(agent) ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro !== null
  ) {
    throw new Error(UNAVAILABLE)
  }
  if (host.publishedWork(sessionId)?.activeTurn) {
    throw new Error('Wait for the agent to finish its turn.')
  }
  const providerSessionId = head.handle.nativeId
  // The transcript still holds the undone turns until the next message.
  if (
    pendingAgentSessionRewindFork(record.rewind, providerSessionId)?.replacesSessionId ===
    providerSessionId
  ) {
    throw new Error('Send a message after rewinding this chat, then copy it.')
  }
  const importer = structuredAgentRuntimeMetadata(agent)?.transcriptImport
  const launchEnv = { ...process.env, ...(await host.deps.resolveLaunchEnv?.(agent)) }
  const store = importer?.conversationStore({ accountHome: record.accountHome, launchEnv })
  const cwd =
    agentSessionPinnedLaunchDirectory(record) ??
    (await host.deps.resolveWorkspacePath?.(record.location.workspaceId))
  if (!importer || !store || !cwd || !isAbsolute(cwd)) {
    throw new Error(UNAVAILABLE)
  }
  const found = await importer.findTranscript({
    providerSessionId,
    store,
    launchEnv,
    workspaceCwd: cwd
  })
  const transcriptPath = found
    ? await importer.admitTranscriptPath({ store, transcriptPath: found })
    : null
  if (!transcriptPath) {
    throw new Error(UNAVAILABLE)
  }
  return { agent, providerSessionId, transcriptPath }
}
