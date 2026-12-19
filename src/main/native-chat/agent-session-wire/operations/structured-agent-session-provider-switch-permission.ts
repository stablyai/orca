import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isAgentChatPermissionChoice,
  resolveQueuedSwitchedChatPermissionMode,
  type ConfiguredChatPermission
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'

export type ConfiguredPermissionModeReader = (
  agent: StructuredAgentId,
  record: AgentSessionRecord
) => ConfiguredChatPermission | string | null

export function resolveCompatiblePermissionMode(
  provider: StructuredAgentId,
  explicitMode: string | undefined,
  currentMode: string | undefined
): string | undefined {
  const supported = agentChatPermissionModes(provider)
  if (!supported) {
    return undefined
  }
  const accepts = (mode: string | undefined): mode is string =>
    typeof mode === 'string' &&
    mode.length > 0 &&
    (mode === 'own' || supported.modes.some((candidate) => candidate === mode))
  if (accepts(explicitMode)) {
    return explicitMode
  }
  return isAgentChatPermissionChoice(currentMode)
    ? savedChatPermissionMode(supported, currentMode)
    : undefined
}

/** Why a pick can't move this chat: an agent with no approval modes would drop the approvals the
 *  chat asks for. Undefined when it can. */
export function queuedPickApprovalRefusal(
  agent: StructuredAgentId,
  current: { provider: StructuredAgentId; permissionMode?: string }
): string | undefined {
  // An unset mode on an agent that asks runs as Ask, so it counts as asking here too.
  const support = agentChatPermissionModes(current.provider)
  const mode = support
    ? savedChatPermissionMode(support, current.permissionMode)
    : current.permissionMode
  if (agentChatPermissionModes(agent) || !mode || mode === 'own' || mode === 'full-access') {
    return undefined
  }
  const name = (id: StructuredAgentId) => tuiAgentDisplayName(id) ?? defaultAgentChatLabel(id)
  return `${name(agent)} can't ask before it acts, so this chat stays on ${name(current.provider)} while it asks for approval.`
}

/** A queued pick never widens what the chat may do: the cards behind it run under the same mode. */
export function resolveQueuedSwitchPermission(
  agent: StructuredAgentId,
  pickedMode: string | undefined,
  current: AgentSessionRecord,
  configuredMode?: ConfiguredPermissionModeReader
): { mode: string | undefined; assignedByHost: boolean } {
  return resolveQueuedSwitchedChatPermissionMode(
    current.provider,
    current.permissionMode,
    agent,
    pickedMode,
    configuredMode?.(agent, current)
  )
}

/** A queued pick never widens what the chat may do: the cards behind it run under the same mode. */
export function queuedPickPermissionMode(
  agent: StructuredAgentId,
  pickedMode: string | undefined,
  current: AgentSessionRecord,
  configuredMode?: ConfiguredPermissionModeReader
): string | undefined {
  return resolveQueuedSwitchPermission(agent, pickedMode, current, configuredMode).mode
}

export type ProviderSwitchPermissionRecheck = (current: AgentSessionRecord) => {
  mode: string | undefined
  assignedByHost: boolean
}

export type ProviderSwitchTargetPermission = {
  permissionMode?: string
  permissionModeAssignedByHost?: boolean
  recheckPermission?: ProviderSwitchPermissionRecheck
}

export function queuedSwitchPermissionResolver(
  target: { agent: StructuredAgentId; permissionMode?: string },
  configuredMode?: ConfiguredPermissionModeReader
): ProviderSwitchPermissionRecheck {
  return (current) =>
    resolveQueuedSwitchPermission(target.agent, target.permissionMode, current, configuredMode)
}

/** Verifies right before commit that Settings or outgoing mode did not change during awaits. */
export function providerSwitchPermissionStillCurrent(
  store: { getRecord: (sessionId: string) => AgentSessionRecord | null | undefined },
  sessionId: string,
  expectedProvider: StructuredAgentId,
  target: ProviderSwitchTargetPermission
): boolean {
  if (!target.recheckPermission) {
    return true
  }
  const latest = store.getRecord(sessionId)
  if (!latest || latest.provider !== expectedProvider) {
    return false
  }
  const current = target.recheckPermission(latest)
  return (
    current.mode === target.permissionMode &&
    current.assignedByHost === target.permissionModeAssignedByHost
  )
}
