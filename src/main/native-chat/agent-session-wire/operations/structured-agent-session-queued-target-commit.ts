import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  commitProviderSwitchOnRecord,
  hostSupportsTargetAgent,
  sessionOwesWorkForProviderSwitch,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import {
  filterSupportedSwitchOptions,
  resolveCompatiblePermissionMode
} from './structured-agent-session-provider-handoff'
import { resettleOpenStructuredAgentSessionConversation } from '../host/structured-agent-session-conversation-open'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** A rewind or /clear in flight owns the conversation; the card waits for it like owed work. */
function conversationEditInFlight(record: AgentSessionRecord): boolean {
  return (
    record.rewind?.phase === 'prepared' ||
    record.rewind?.phase === 'provider-succeeded' ||
    (record.conversationCommand?.command === 'clear' &&
      (record.conversationCommand.phase === 'prepared' ||
        record.conversationCommand.state === 'unknown'))
  )
}

/** `deferred`: the card must wait, unclaimed, until the current agent owes no work. */
export type QueuedTargetCommit = 'committed' | 'unchanged' | 'deferred'

/** A queued message owns its target until this exact dispatch boundary. */
export async function commitQueuedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection,
  messageId: string
): Promise<QueuedTargetCommit> {
  let record = context.deps.store.getRecord(sessionId)
  const session = context.sessions.get(sessionId)
  if (!record || !session || target.agent === record.provider) {
    return 'unchanged'
  }
  if (!(context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())) {
    context.deps.logger.warn(
      'dropping queued target selection while provider switching is disabled',
      {
        scope: 'queued-target-selection',
        sessionId,
        agent: target.agent
      }
    )
    return 'unchanged'
  }
  if (!hostSupportsTargetAgent(context.deps, record, target.agent)) {
    throw new Error(`Could not resolve ${target.agent} for this queued message.`)
  }
  // After a crash the dead lease must be reconciled first, or the commit refuses ownership.
  if (!session.child && record.lease.unreconciled && context.reconcileLeases) {
    await context.reconcileLeases(sessionId)
    await resettleOpenStructuredAgentSessionConversation(context.deps, sessionId, session)
    record = context.deps.store.getRecord(sessionId)
    if (!record || target.agent === record.provider) {
      return 'unchanged'
    }
  }
  // Before resolving: a launch-scoped account read prepares the agent, too costly per drain wake.
  if (
    conversationEditInFlight(record) ||
    (await sessionOwesWorkForProviderSwitch(context, sessionId, session))
  ) {
    return 'deferred'
  }
  if (!context.deps.resolveSwitchAccountHome) {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  let accountHome: AgentSessionAccountHome
  try {
    accountHome = await context.deps.resolveSwitchAccountHome(target.agent, record)
  } catch {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  // An idle agent stays running between turns; the next message belongs to the new one.
  if (session.child) {
    await context.stopAgent(sessionId, { cause: 'evict', resting: true })
  }
  const latest = context.deps.store.getRecord(sessionId)
  if (!latest || target.agent === latest.provider) {
    return 'unchanged'
  }
  if (
    session.child !== null ||
    latest.lease.ownerProcess !== null ||
    latest.lease.claimStatus !== 'released' ||
    conversationEditInFlight(latest) ||
    (await sessionOwesWorkForProviderSwitch(context, sessionId, session))
  ) {
    return 'deferred'
  }
  const options = filterSupportedSwitchOptions(context.deps.agents, target.agent, target.options)
  const permissionMode = resolveCompatiblePermissionMode(
    target.agent,
    target.permissionMode,
    latest.permissionMode
  )
  await commitProviderSwitchOnRecord(context, sessionId, session, latest, {
    provider: target.agent,
    accountHome,
    ...(options ? { options } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    keepQueuedMessageId: messageId
  })
  return 'committed'
}
