import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { applyStructuredAgentSessionPermissionPick } from '../options/structured-agent-session-live-permission'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  hostSupportsTargetAgent,
  type ProviderSwitchHostContext
} from './structured-agent-session-provider-switch-commit'
import {
  filterSupportedSwitchOptions,
  queuedPickPermissionMode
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
  if (!record) {
    return false
  }
  if (target.agent === record.provider) {
    // Its agent is already current: the pick may still narrow, never widen, what the chat may do.
    const narrowed = queuedPickPermissionMode(
      target.agent,
      target.permissionMode,
      record.permissionMode
    )
    if (target.permissionMode && narrowed && narrowed !== record.permissionMode) {
      const fence = structuredAgentSessionConversationFence(context.deps.store, sessionId)
      await context.deps.store.replaceSessionOptions({
        sessionId,
        fence,
        permissionMode: narrowed,
        now: context.now()
      })
      // A kept agent narrows now too, as a pick in the permission menu does, before this card runs.
      await applyStructuredAgentSessionPermissionPick(context, {
        sessionId,
        fence,
        publish: () => context.publishWorkChanged(sessionId),
        logger: context.deps.logger
      })
    }
    return false
  }
  if (!hostSupportsTargetAgent(context.deps, record, target.agent)) {
    throw new Error(`Could not resolve ${target.agent} for this queued message.`)
  }
  if (!context.deps.resolveSwitchAccountHome) {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  const requestedPermissionMode = queuedPickPermissionMode(
    target.agent,
    target.permissionMode,
    record.permissionMode
  )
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
  const permissionMode = queuedPickPermissionMode(
    target.agent,
    target.permissionMode,
    latest.permissionMode
  )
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
