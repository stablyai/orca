import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  hostSupportsTargetAgent,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import {
  filterSupportedSwitchOptions,
  resolveCompatiblePermissionMode
} from './structured-agent-session-provider-handoff'

/** Stages the pick of a card the writer just claimed. The delivery loop commits it right before
 *  it hands that send over, so a pick never moves the chat unless its own message goes next.
 *  False: nothing to switch, or the host closed while the account resolved. */
export async function stageQueuedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection,
  clientMessageId: string,
  closed: () => boolean
): Promise<boolean> {
  const record = context.deps.store.getRecord(sessionId)
  if (!record || target.agent === record.provider) {
    return false
  }
  if (!hostSupportsTargetAgent(context.deps, record, target.agent)) {
    throw new Error(`Could not resolve ${target.agent} for this queued message.`)
  }
  if (!context.deps.resolveSwitchAccountHome) {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  const requestedPermissionMode = queuedPickPermissionMode(target, record.permissionMode)
  let accountHome: AgentSessionAccountHome
  try {
    accountHome = await context.deps.resolveSwitchAccountHome(
      target.agent,
      record,
      requestedPermissionMode
    )
  } catch {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  const latest = context.deps.store.getRecord(sessionId)
  if (closed() || !latest || target.agent === latest.provider) {
    return false
  }
  const options = filterSupportedSwitchOptions(context.deps.agents, target.agent, target.options)
  const permissionMode = queuedPickPermissionMode(target, latest.permissionMode)
  const now = context.now()
  await context.deps.store.updateRecord(sessionId, {
    kind: 'stage-provider-switch',
    pending: {
      provider: target.agent,
      accountHome,
      ...(options ? { options } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      fromProvider: latest.provider,
      requestedAt: now,
      forSubmission: clientMessageId
    },
    now
  })
  context.publishWorkChanged(sessionId)
  return true
}

const PERMISSION_BREADTH = ['ask', 'accept-edits', 'auto', 'full-access']

/** A queued pick never widens what the chat may do: the cards behind it run under the same mode. */
function queuedPickPermissionMode(
  target: StructuredAgentSessionTargetSelection,
  currentMode: string | undefined
): string | undefined {
  const picked = resolveCompatiblePermissionMode(target.agent, target.permissionMode, currentMode)
  const breadth = (mode: string | undefined) => PERMISSION_BREADTH.indexOf(mode ?? '')
  return breadth(picked) > Math.max(breadth(currentMode), 0)
    ? resolveCompatiblePermissionMode(target.agent, undefined, currentMode)
    : picked
}
