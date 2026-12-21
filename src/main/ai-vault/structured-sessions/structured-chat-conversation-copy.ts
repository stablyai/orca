import {
  agentPinsAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentForksThroughChat } from '../../../shared/agent-launch/startup/agent-resume-argv'
import {
  agentSessionProviderHandleChainHead,
  type StructuredAgentId
} from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { isAiVaultAgent } from '../listing/session-list-result-validation'
import { findResumeOwnership } from './structured-session-ownership'

type CopySourceBinding = {
  agent: StructuredAgentId
  accountHome: AgentSessionAccountHome | null
  useCurrentHead: boolean
}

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
  if (!host || !ownership || !record || !copy) {
    throw new Error('This chat is no longer in Orca, so it cannot be copied to a new CLI.')
  }
  if (ownership.role === 'head' && !ownership.displaced) {
    return copyStructuredChatRecordConversation(record, ownership.providerSessionId)
  }
  return copyStructuredChatRecordConversation(record, ownership.providerSessionId, {
    agent: ownership.provider,
    accountHome: ownership.key.home,
    useCurrentHead: false
  })
}

export async function copyStructuredChatRecordConversation(
  record: AgentSessionRecord,
  providerSessionId: string,
  source?: CopySourceBinding
): Promise<AiVaultPrepareSessionResumeResult> {
  const host = getStructuredAgentSessionHost()
  const copy = host?.deps.adapter.copyConversation
  if (!host) {
    throw new Error('This chat cannot be copied to a new CLI.')
  }
  record = host.deps.store.requireWritableRecord(record.sessionId)
  const useCurrentHead = !source || source.useCurrentHead
  const sourceAgent = useCurrentHead ? record.provider : source.agent
  if (!copy || !isAiVaultAgent(sourceAgent)) {
    throw new Error('This chat cannot be copied to a new CLI.')
  }
  let accountHome: AgentSessionAccountHome
  if (useCurrentHead) {
    accountHome = record.accountHome
  } else {
    const definition = structuredAgentRuntimeMetadata(sourceAgent)?.definition
    if (
      !source.accountHome ||
      !definition ||
      !agentPinsAccountHome(definition, source.accountHome)
    ) {
      throw new Error('This chat cannot be copied to a new CLI.')
    }
    accountHome = source.accountHome
  }
  const forkedSession = await copy.call(host.deps.adapter, {
    identity: {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: sourceAgent,
      providerHandle: useCurrentHead
        ? (agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle ?? null)
        : null
    },
    providerSessionId,
    accountHome
  })
  if (
    !forkedSession.sessionId.trim() ||
    forkedSession.sessionId === providerSessionId ||
    findResumeOwnership({
      agent: sourceAgent,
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
      // Use the matched source provider’s CLI; an opencode2 history row may run opencode.
      agent: sourceAgent
    }
  }
}
