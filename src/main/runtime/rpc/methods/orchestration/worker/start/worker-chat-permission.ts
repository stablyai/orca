import {
  accessRank,
  type AgentChatPermissionChoice
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  hasTypedAgentPermission,
  resolveAgentPermission,
  type AgentPermissionSettings
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  agentChatPermissionModes,
  savedChatPermissionMode,
  structuredAgentPermissionModes
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'

export type CoordinatorChatPermission = {
  agent: string
  mode: AgentChatPermissionChoice
}

export function workerChatPermissionSupport(agent: string) {
  return structuredAgentPermissionModes(
    agent,
    structuredAgentRuntimeMetadata(agent)?.definition.permissionModes
  )
}

export function snapshotCoordinatorChatPermission(
  caller: OrchestrationEntryCaller | undefined
): CoordinatorChatPermission | undefined {
  const session = sessionCallerOf(caller)
  const host = session && getStructuredAgentSessionHost()
  if (!session || !host) {
    return undefined
  }
  const { sessionId } = session
  const record = host.deps.store.getRecord(sessionId)
  if (!record) {
    return undefined
  }
  const support = workerChatPermissionSupport(record.provider)
  if (!support) {
    return undefined
  }
  const saved = savedChatPermissionMode(support, record.permissionMode)
  const { adapter } = host.deps
  const launch = host.reads.childLaunchPermissionMode(sessionId)
  const requiresAcquisition = adapter.permissionModeRequiresAcquisition?.(sessionId, saved)
  if (saved === 'own') {
    const pending = requiresAcquisition ?? (launch !== undefined && launch !== 'own')
    return { agent: record.provider, mode: pending ? 'ask' : saved }
  }
  const running = adapter.runningPermissionMode?.(sessionId) ?? launch
  const pending = requiresAcquisition === true || (running !== undefined && running !== saved)
  return { agent: record.provider, mode: pending ? 'ask' : saved }
}

/** The mode a new worker chat starts in, or undefined to start it like a new chat. */
export function workerChatPermissionMode(
  parent: CoordinatorChatPermission | undefined,
  agent: string,
  settings: AgentPermissionSettings
): AgentChatPermissionChoice | undefined {
  if (!parent || parent.agent === agent) {
    return parent?.mode
  }
  // Another agent's own settings say nothing about this one's: it takes the new-chat default.
  if (parent.mode === 'own') {
    return undefined
  }
  if (!isTuiAgent(agent)) {
    return parent.mode
  }
  const workerSetting = resolveAgentPermission(agent, settings)
  // An agent without its own setting shares the chat's mode (#49380) unless the shared default is 'own' (#97521).
  if (
    !hasTypedAgentPermission(settings) ||
    (workerSetting.source === 'all' && workerSetting.choice !== 'own')
  ) {
    return parent.mode
  }
  // An 'own' choice keeps the agent's own settings, never above the chat's mode (#59514).
  if (workerSetting.choice === 'own') {
    // Only under Full access is the agent's own config surely within the chat's mode.
    return parent.mode === 'full-access' ? 'own' : parent.mode
  }
  const support = agentChatPermissionModes(agent)
  if (!support) {
    return parent.mode
  }
  // Compare what the agent can run: a mode it lacks asks, so the cap never exceeds the chat's.
  const capped = savedChatPermissionMode(support, workerSetting.choice)
  const chat = savedChatPermissionMode(support, parent.mode)
  return accessRank(capped) < accessRank(chat) ? capped : chat
}
