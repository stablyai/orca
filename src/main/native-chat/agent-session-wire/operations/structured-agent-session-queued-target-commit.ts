import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  commitProviderSwitchOnRecord,
  hostSupportsTargetAgent,
  sessionOwesWorkForProviderSwitch,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'

/** `deferred`: the card must wait, unclaimed, until the current agent owes no work. */
export type QueuedTargetCommit = 'committed' | 'unchanged' | 'deferred'

/** A queued message owns its target until this exact dispatch boundary. */
export async function commitQueuedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection,
  messageId: string
): Promise<QueuedTargetCommit> {
  const record = context.deps.store.getRecord(sessionId)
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
  // Before resolving: a launch-scoped account read prepares the agent, too costly per drain wake.
  if (await sessionOwesWorkForProviderSwitch(context, sessionId, session)) {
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
  await commitProviderSwitchOnRecord(context, sessionId, session, record, {
    provider: target.agent,
    accountHome,
    ...(target.options ? { options: { ...target.options } } : {}),
    ...(target.permissionMode ? { permissionMode: target.permissionMode } : {}),
    keepQueuedMessageId: messageId
  })
  return 'committed'
}
