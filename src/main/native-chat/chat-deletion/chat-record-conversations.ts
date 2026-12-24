import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionProviderHandleChain } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { AgentSessionConversationKeys } from '../../runtime/agent-session/records/agent-session-conversation-key-index'
import { deletedChatConversationKey, type DeletedChatConversation } from './deleted-chats'

/** Every conversation a record holds, including those kept only for history ownership. */
export function chatRecordConversations(
  record: Pick<
    AgentSessionRecord,
    'provider' | 'providerHandleChain' | 'earlierProviderHandleChains'
  >
): DeletedChatConversation[] {
  const conversations: DeletedChatConversation[] = []
  const addChain = (provider: string, chain: AgentSessionRecord['providerHandleChain']) => {
    const history = structuredAgentRuntimeMetadata(provider)?.sessionHistory
    for (const link of chain) {
      conversations.push({
        provider,
        providerSessionId: history ? history.rowSessionId(link) : link.handle.nativeId
      })
    }
  }
  addChain(record.provider, record.providerHandleChain)
  for (const earlier of record.earlierProviderHandleChains ?? []) {
    const chain = decodePersistedAgentSessionProviderHandleChain(earlier.handleChain)
    if (chain) {
      addChain(earlier.provider, chain)
    }
  }
  return conversations
}

export const chatRecordConversationKeys: AgentSessionConversationKeys = (record) =>
  chatRecordConversations(record).map(deletedChatConversationKey)
