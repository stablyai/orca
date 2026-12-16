// Recreate the chat's provider session in place: fresh session, same agent, Orca's journal as context.

import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_PROVIDER_RECREATED_PRESENTATION,
  agentSessionProviderSessionRecreatable,
  type AgentSessionRecreateProviderSessionResult
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-recreate'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  attachParamsForRecord,
  resettleOpenStructuredAgentSessionConversation
} from '../host/structured-agent-session-conversation-open'
import {
  hostSupportsTargetAgent,
  sessionOwesWorkForProviderSwitch,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import {
  hasConversationHistorySinceClear,
  providerDisplayName,
  writeOwedProviderSwitchDivider
} from './structured-agent-session-provider-handoff'

const refused = (
  reason: Extract<AgentSessionRecreateProviderSessionResult, { outcome: 'refused' }>['reason']
): AgentSessionRecreateProviderSessionResult => ({ outcome: 'refused', reason })

function recordBusy(record: AgentSessionRecord | null): boolean {
  return (
    !record ||
    record.rewind?.phase === 'prepared' ||
    record.rewind?.phase === 'provider-succeeded' ||
    record.conversationCommand?.phase === 'prepared' ||
    record.lease.ownerProcess !== null ||
    record.lease.claimStatus !== 'released'
  )
}

/** Runs under the chat's serialization with the conversation already open. */
export async function recreateStructuredAgentSessionProviderSession(
  ctx: ProviderSwitchHostContext,
  sessionId: string
): Promise<AgentSessionRecreateProviderSessionResult> {
  const session = ctx.sessions.get(sessionId)
  let record = session ? ctx.deps.store.getRecord(sessionId) : null
  if (!session || !record || ctx.deps.store.isSessionUnreadable?.(sessionId)) {
    return refused('busy')
  }
  const provider: StructuredAgentId = record.provider
  if (
    !agentSessionProviderSessionRecreatable(provider) ||
    !hostSupportsTargetAgent(ctx.deps, record, provider)
  ) {
    return refused('unsupported')
  }
  if (!session.child && record.lease.unreconciled && ctx.reconcileLeases) {
    await ctx.reconcileLeases(sessionId)
    await resettleOpenStructuredAgentSessionConversation(ctx.deps, sessionId, session)
  }
  if (await sessionOwesWorkForProviderSwitch(ctx, sessionId, session)) {
    return refused('busy')
  }
  let accountHome: AgentSessionAccountHome
  try {
    const resolve = ctx.deps.resolveSwitchAccountHome
    if (!resolve) {
      return refused('noAccount')
    }
    accountHome = await resolve(provider, record, record.permissionMode)
  } catch {
    return refused('noAccount')
  }
  if (session.child) {
    await ctx.stopAgent(sessionId, { cause: 'evict', resting: true })
  }
  record = ctx.deps.store.getRecord(sessionId)
  if (
    ctx.deps.store.isSessionUnreadable?.(sessionId) ||
    ctx.sessions.get(sessionId) !== session ||
    session.child !== null ||
    recordBusy(record) ||
    record?.provider !== provider ||
    (await sessionOwesWorkForProviderSwitch(ctx, sessionId, session))
  ) {
    return refused('busy')
  }
  // A switch divider still owed lands before this note, as it would before a later switch.
  await writeOwedProviderSwitchDivider(session.journal, record)
  const now = ctx.now()
  const carryContext = await hasConversationHistorySinceClear(
    session.journal,
    record.lease.runtimeFence
  )
  const updated = await ctx.deps.store.updateRecord(sessionId, {
    kind: 'recreate-provider-session',
    commit: { accountHome, boundaryOperationId: `recreate:${now}:${provider}`, carryContext, now }
  })
  const conversation = ctx.deps.store.getConversation(sessionId)
  if (conversation) {
    session.params = attachParamsForRecord(conversation, {
      clientOperationId: session.params.envelope.clientOperationId,
      expectedRuntimeFence: updated.lease.runtimeFence
    })
  }
  const agent = tuiAgentDisplayName(provider) ?? providerDisplayName(provider)
  await session.journal.appendItem(
    { provider: 'orca', clientMessageId: `provider-recreated:fence-${updated.lease.runtimeFence}` },
    {
      kind: 'status',
      presentation: AGENT_SESSION_PROVIDER_RECREATED_PRESENTATION,
      text: carryContext
        ? `Started a new ${agent} session with the current sign-in. Your next message sends the earlier conversation as context.`
        : `Started a new ${agent} session with the current sign-in.`
    },
    { fence: updated.lease.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  ctx.publish(sessionId, session.journal)
  ctx.publishWorkChanged(sessionId)
  return { outcome: 'recreated' }
}
