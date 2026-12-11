import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { onStructuredAgentSessionHostChanged } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { pluginAgentSessionId } from '../workers/host-api/plugin-workspace-projection'
import type { PluginActiveAgentSources } from './plugin-active-agent'

/** The local conversation store's answers; null until the agent-session host is installed. */
export const localPluginChatSources: Pick<
  PluginActiveAgentSources,
  'canonicalChatSessionId' | 'readChat'
> = {
  canonicalChatSessionId: (sessionId) => createChatOrcaSessionIdResolver()(sessionId),
  readChat: (sessionId) => {
    const record = readAgentSessionRecordStore()?.getRecord(sessionId)
    if (!record) {
      return null
    }
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    return {
      providerSessionId: pluginAgentSessionId(head ? { id: head.handle.nativeId } : null) ?? null,
      agent: head?.handle.agent ?? null
    }
  }
}

/** Tells `notify` whenever a chat record is written, following the host as it is installed. */
export function watchPluginChatRecords(notify: () => void): () => void {
  let stopRecords: (() => void) | undefined
  const follow = (): void => {
    stopRecords?.()
    stopRecords = readAgentSessionRecordStore()?.onRecordsChanged?.(() => notify())
  }
  follow()
  const stopHost = onStructuredAgentSessionHostChanged(follow)
  return () => {
    stopHost()
    stopRecords?.()
  }
}
