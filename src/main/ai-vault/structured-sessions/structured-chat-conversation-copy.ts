import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentForksThroughChat } from '../../../shared/agent-launch/startup/agent-resume-argv'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isAiVaultAgent } from '../listing/session-list-result-validation'
import { findResumeOwnership } from './structured-session-ownership'
import { CODEX_PROFILE_SESSION_OPTION_ID } from '../../../shared/agent-launch/startup/codex-profile'

/** On the chat’s execution host, create an unowned copy for agents whose adapters handle forks. */
export async function copyStructuredChatConversation(
  args: AiVaultPrepareSessionResumeArgs
): Promise<AiVaultPrepareSessionResumeResult | null> {
  if (args.fork && args.agent === 'codex') {
    // A history row knows no profile, and Codex refuses the thread without it; the chat's own fork carries it.
    const owner = findResumeOwnership(args)
    const profile = owner
      ? getStructuredAgentSessionHost()?.deps.store.getRecord(owner.sessionId)?.options?.[
          CODEX_PROFILE_SESSION_OPTION_ID
        ]
      : undefined
    if (profile) {
      throw new Error(
        `This chat runs Codex with the profile "${profile}". Use Continue in terminal in the chat, so the terminal starts with that profile.`
      )
    }
  }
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
  return copyStructuredChatRecordConversation(record, ownership.providerSessionId)
}

export async function copyStructuredChatRecordConversation(
  record: AgentSessionRecord,
  providerSessionId: string
): Promise<AiVaultPrepareSessionResumeResult> {
  const host = getStructuredAgentSessionHost()
  const copy = host?.deps.adapter.copyConversation
  if (!host) {
    throw new Error('This chat cannot be copied to a new CLI.')
  }
  record = host.deps.store.requireWritableRecord(record.sessionId)
  if (!copy || !isAiVaultAgent(record.provider)) {
    throw new Error('This chat cannot be copied to a new CLI.')
  }
  const forkedSession = await copy.call(host.deps.adapter, {
    identity: {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: record.provider,
      providerHandle:
        agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle ?? null
    },
    providerSessionId,
    accountHome: record.accountHome
  })
  if (
    !forkedSession.sessionId.trim() ||
    forkedSession.sessionId === providerSessionId ||
    findResumeOwnership({
      agent: record.provider,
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
      // Use the chat provider’s CLI; an opencode2 history row may run opencode.
      agent: record.provider
    }
  }
}
