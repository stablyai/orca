import {
  accessRank,
  type AgentChatPermissionChoice
} from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  hasTypedAgentPermission,
  resolveAgentPermission,
  supportsLaunchPermissionMode,
  type AgentPermissionSettings
} from '../../../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { WorkerStartInput } from './worker-start-input'
import { managedAgentPolicy } from '../../../../../../../shared/orca-profiles/managed-device-policy'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  managedChatMatches,
  managedPermissionMode,
  assertManagedAgentSettings,
  deviceAllowsMode
} from '../../../../../../../shared/orca-profiles/managed-agent-launch'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'

export type CoordinatorChatPermission = {
  agent: string
  mode: AgentChatPermissionChoice
  binding?: string
}

type WorkerPermissionContext = {
  runtime: OrcaRuntimeService
  orchestrationCaller?: OrchestrationEntryCaller
}

export function workerStartParent(
  params: WorkerStartInput,
  { runtime, orchestrationCaller }: WorkerPermissionContext,
  followUp: boolean
): CoordinatorChatPermission | undefined {
  if (params.on || params.terminal) {
    if (managedAgentPolicy || (params.terminal && (params.surface || params.permissionMode))) {
      throw new OrchestrationError(
        'invalid_argument',
        'Select a new local worker, not a reused or remote terminal.',
        { effectsApplied: false }
      )
    }
    return undefined
  }
  if (!managedAgentPolicy) {
    return snapshotCoordinatorChatPermission(orchestrationCaller)
  }
  const parent = managedWorkerParent(runtime, params.from, orchestrationCaller)
  if (!parent || followUp) {
    throw new OrchestrationError(
      'invalid_argument',
      'A managed worker requires a recorded local parent and a fresh launch.',
      { effectsApplied: false }
    )
  }
  return parent
}

export function workerDispatchPermission(
  args: {
    runtime: OrcaRuntimeService
    params: WorkerStartInput
    callerSession?: OrchestrationEntryCaller
    parentPermission?: CoordinatorChatPermission
  },
  agent: TuiAgent | undefined,
  surface: 'structured' | 'terminal'
) {
  const { runtime, params, callerSession, parentPermission } = args
  if (!managedAgentPolicy) {
    const requested = params.permissionMode
    if (requested) {
      const target = surface === 'structured' ? 'chat' : 'terminal'
      if (!agent || !supportsLaunchPermissionMode(agent, target, requested)) {
        throw new OrchestrationError(
          'invalid_argument',
          'The selected worker cannot apply this permission mode.',
          { effectsApplied: false }
        )
      }
      const ceiling = parentPermission?.mode
      if (ceiling && ceiling !== 'own' && accessRank(requested) > accessRank(ceiling)) {
        throw new OrchestrationError(
          'invalid_argument',
          'A worker cannot exceed its coordinator’s permission mode.',
          { effectsApplied: false }
        )
      }
    }
    return requested
  }
  const parent = managedWorkerParent(runtime, params.from, callerSession)
  if (
    !agent ||
    agent !== params.agent ||
    !parent ||
    !parentPermission ||
    parent.binding !== parentPermission.binding ||
    parent.agent !== parentPermission.agent ||
    parent.mode !== parentPermission.mode ||
    (params.surface && (params.surface === 'chat') !== (surface === 'structured'))
  ) {
    throw new Error('Cannot verify the selected managed worker and its immediate parent.')
  }
  assertManagedAgentSettings(agent, runtime.requireStore().getSettings())
  return managedPermissionMode(agent, params.permissionMode, parent)
}

function managedWorkerParent(
  runtime: Pick<OrcaRuntimeService, 'managedTerminalLaunch'>,
  from: string,
  caller: OrchestrationEntryCaller | undefined
): CoordinatorChatPermission | undefined {
  if (!caller) {
    return runtime.managedTerminalLaunch(from)
  }
  const session = sessionCallerOf(caller)
  const record = session && getStructuredAgentSessionHost()?.deps.store.getRecord(session.sessionId)
  if (
    !record ||
    record.location.workspaceId !== session.workspaceId ||
    !managedChatMatches(record) ||
    !deviceAllowsMode(record.permissionMode)
  ) {
    return undefined
  }
  return {
    agent: record.provider,
    mode: record.permissionMode,
    binding: `${session.sessionId}:${record.lease.runtimeFence}`
  }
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
  const support = agentChatPermissionModes(record.provider)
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
  agent: TuiAgent,
  settings: AgentPermissionSettings
): AgentChatPermissionChoice | undefined {
  if (!parent || parent.agent === agent) {
    return parent?.mode
  }
  // Another agent's own settings say nothing about this one's: it takes the new-chat default.
  if (parent.mode === 'own') {
    return undefined
  }
  const workerSetting = resolveAgentPermission(agent, settings)
  // An agent without its own setting shares the chat's mode, even one raised by hand (#49380).
  if (!hasTypedAgentPermission(settings) || workerSetting.source === 'all') {
    return parent.mode
  }
  // An agent with its own setting keeps it, never above the chat's mode (#59514).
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
