import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentForksThroughChat } from '../../../shared/agent-launch/startup/agent-resume-argv'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  agentSessionProviderHandleChainHead,
  type StructuredAgentId
} from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isAiVaultAgent } from '../listing/session-list-result-validation'
import { findResumeOwnership } from './structured-session-ownership'
import { ownershipPredatesAgentSwitch } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'

/** On the chat’s execution host, create an unowned copy for agents whose adapters handle forks. */
export async function copyStructuredChatConversation(
  args: AiVaultPrepareSessionResumeArgs
): Promise<AiVaultPrepareSessionResumeResult | null> {
  if (!args.fork || !agentForksThroughChat(args.agent)) {
    return null
  }
  const host = getStructuredAgentSessionHost()
  const ownership = findResumeOwnership(args)
  const record =
    ownership &&
    host &&
    host.deps.store.selectWritableRecord(ownership.sessionId).kind !== 'missing'
      ? host.deps.store.requireWritableRecord(ownership.sessionId)
      : undefined
  const copy = host?.deps.adapter.copyConversation
  const switched = ownership && record && ownershipPredatesAgentSwitch(ownership, record.provider)
  if (!host || !ownership || !record || !copy || switched) {
    throw new Error('This chat is no longer in Orca, so it cannot be copied to a new CLI.')
  }
  return copyStructuredChatRecordConversation(
    record,
    ownership.providerSessionId,
    ownership.displaced ? { agent: ownership.provider, accountHome: ownership.key.home } : undefined
  )
}

export async function copyStructuredChatRecordConversation(
  record: AgentSessionRecord,
  providerSessionId: string,
  source?: { agent: StructuredAgentId; accountHome: AgentSessionAccountHome | null }
): Promise<AiVaultPrepareSessionResumeResult> {
  const host = getStructuredAgentSessionHost()
  const copy = host?.deps.adapter.copyConversation
  if (!host) {
    throw new Error('This chat cannot be copied to a new CLI.')
  }
  record = host.deps.store.requireWritableRecord(record.sessionId)
  const agent = source?.agent ?? record.provider
  // An earlier conversation copies under its own validated account, never another.
  const accountHome = source ? source.accountHome : record.accountHome
  if (!copy || !isAiVaultAgent(agent) || !accountHome) {
    throw new Error('This chat cannot be copied to a new CLI.')
  }
  const forkedSession = await copy.call(host.deps.adapter, {
    identity: {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent,
      providerHandle: source
        ? null
        : (agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle ?? null)
    },
    providerSessionId,
    accountHome
  })
  if (
    !forkedSession.sessionId.trim() ||
    forkedSession.sessionId === providerSessionId ||
    findResumeOwnership({
      agent,
      sessionId: forkedSession.sessionId,
      filePath: ''
    })
  ) {
    throw new Error('The agent returned a conversation already owned by a chat instead of a copy.')
  }
  return {
    useRealCodexHome: false,
    forkedSession: {
      ...forkedSession,
      // Use the copied conversation’s CLI; an opencode2 history row may run opencode.
      agent
    }
  }
}
