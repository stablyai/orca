import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  commitProviderSwitchOnRecord,
  hostSupportsTargetAgent,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'

/** A queued message owns its target until this exact dispatch boundary. */
export async function commitQueuedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection
): Promise<boolean> {
  const record = context.deps.store.getRecord(sessionId)
  const session = context.sessions.get(sessionId)
  if (!record || !session || target.agent === record.provider) {
    return false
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
    return false
  }
  if (!hostSupportsTargetAgent(context.deps, record, target.agent)) {
    throw new Error(`Could not resolve ${target.agent} for this queued message.`)
  }
  if (!context.deps.resolveAgentAccountHome) {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  let accountHome: AgentSessionAccountHome
  try {
    accountHome = await context.deps.resolveAgentAccountHome(target.agent)
  } catch {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  if (context.startFlights?.get(sessionId) || (await context.readStopping(sessionId))) {
    return false
  }
  if (session.child) {
    await context.stopAgent(sessionId, { cause: 'evict', resting: true })
    return true
  }
  await commitProviderSwitchOnRecord(context, sessionId, session, record, {
    provider: target.agent,
    accountHome,
    ...(target.options ? { options: { ...target.options } } : {}),
    ...(target.permissionMode ? { permissionMode: target.permissionMode } : {})
  })
  return true
}
