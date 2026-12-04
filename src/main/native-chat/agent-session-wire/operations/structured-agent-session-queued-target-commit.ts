import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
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

/** The account a claimed card's pick launches under, read without holding the chat's lane.
 *  Null: the pick names the agent the chat already runs. Throws when the agent can't be used. */
export async function resolveQueuedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection
): Promise<AgentSessionAccountHome | null> {
  const record = context.deps.store.getRecord(sessionId)
  if (!record || target.agent === record.provider) {
    return null
  }
  if (!hostSupportsTargetAgent(context.deps, record, target.agent)) {
    throw new Error(`Could not resolve ${target.agent} for this queued message.`)
  }
  if (!context.deps.resolveSwitchAccountHome) {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
  try {
    return await context.deps.resolveSwitchAccountHome(
      target.agent,
      record,
      queuedPickPermissionMode(target.agent, target.permissionMode, record.permissionMode)
    )
  } catch {
    throw new Error(`Could not resolve an account for ${target.agent}.`)
  }
}

/** Stages the pick of a card the writer claimed, with the account resolved for it. The delivery
 *  loop commits it right before it hands that send over, so a pick never moves the chat unless its
 *  own message goes next. False: nothing to switch. */
export async function stageResolvedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection,
  clientMessageId: string,
  accountHome: AgentSessionAccountHome | null
): Promise<boolean> {
  const latest = context.deps.store.getRecord(sessionId)
  if (!latest) {
    return false
  }
  if (target.agent === latest.provider) {
    // Its agent is already current: the pick may still narrow, never widen, what the chat may do.
    const narrowed = queuedPickPermissionMode(
      target.agent,
      target.permissionMode,
      latest.permissionMode
    )
    if (target.permissionMode && narrowed && narrowed !== latest.permissionMode) {
      await context.deps.store.replaceSessionOptions({
        sessionId,
        fence: structuredAgentSessionConversationFence(context.deps.store, sessionId),
        permissionMode: narrowed,
        now: context.now()
      })
    }
    return false
  }
  if (!accountHome) {
    // The chat moved off this pick's agent while it resolved; the account must be read again.
    throw new Error(`Could not resolve an account for ${target.agent}.`)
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

/** Resolve and stage in one step, for a caller already inside the chat's lane (Send now). */
export async function stageQueuedStructuredAgentSessionTarget(
  context: ProviderSwitchHostContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection,
  clientMessageId: string,
  closed: () => boolean
): Promise<boolean> {
  const accountHome = await resolveQueuedStructuredAgentSessionTarget(context, sessionId, target)
  if (closed()) {
    return false
  }
  return stageResolvedStructuredAgentSessionTarget(
    context,
    sessionId,
    target,
    clientMessageId,
    accountHome
  )
}
