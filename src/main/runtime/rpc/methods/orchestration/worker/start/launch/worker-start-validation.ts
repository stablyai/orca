import { assertCodexLaunchTier } from '../../../../../../../agent-launch/codex-launch-service-tier'
import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  isTuiAgentEnabled,
  TUI_AGENT_AUTO_PICK_ORDER
} from '../../../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { listedAgentIds } from '../../../../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import type { AgentLaunchSurface } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-surface'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  assertAgentDetectionHostRunning,
  detectAgentsOnHost,
  HOST_DEFAULT_AGENT_DETECTION,
  resolveConfiguredWindowsAgentDetectionHost
} from '../../../../../../../preflight/workspace-agent-detection'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { hostDetectionOptions } from '../../../../preflight/preflight'
import type { FederationAttachStartInput } from '../../../../../../../../shared/rpc-contract/orchestration/orchestration-federation-start-params'
import {
  assertWorkerLaunchPreferencesCreateTerminal,
  createWorkerLaunchReceipt,
  formatDroppedInheritedLaunchWarning,
  resolveWorkerLaunchPreferences
} from './worker-launch-preferences'
import type { WorkerStartInput } from '../worker-start-input'

type WorkerStartLaunch = ReturnType<typeof resolveWorkerLaunchPreferences>

const inFlightMissingAgentDetection = new Map<string, Promise<string[] | null>>()

function detectHostAgentsForHint(runtime: OrcaRuntimeService): Promise<string[] | null> {
  let host = HOST_DEFAULT_AGENT_DETECTION
  try {
    host = resolveConfiguredWindowsAgentDetectionHost(runtime.requireStore())
  } catch {
    host = HOST_DEFAULT_AGENT_DETECTION
  }
  const options = hostDetectionOptions(runtime)
  const key = JSON.stringify([host, options ?? null])
  const existing = inFlightMissingAgentDetection.get(key)
  if (existing) {
    return existing
  }
  const probe = (async () => {
    await assertAgentDetectionHostRunning(host)
    return await detectAgentsOnHost(host, options)
  })()
    .catch(() => null)
    .finally(() => {
      inFlightMissingAgentDetection.delete(key)
    })
  inFlightMissingAgentDetection.set(key, probe)
  return probe
}

const TERMINAL_WITH_AGENT_REFUSAL =
  '--terminal continues the agent already running there, in its current conversation. To start fresh, use --worktree or --agent without --terminal.'

export function validateFederatedWorkerStartPlacement(
  params: WorkerStartInput,
  createsWorktree: boolean
): void {
  if (createsWorktree && !params.repo) {
    throw new OrchestrationError(
      'invalid_argument',
      'Remote new-child and new-top-level require an explicit --repo from remote discovery.'
    )
  }
  if (createsWorktree && params.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal cannot combine with remote new-worktree creation.'
    )
  }
  if (!createsWorktree && (params.name || params.repo || params.baseBranch || params.setup)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Creation and setup options apply only to remote new-child or new-top-level worktrees.'
    )
  }
  if (params.terminal && params.agent) {
    throw new OrchestrationError('invalid_argument', TERMINAL_WITH_AGENT_REFUSAL)
  }
  if (!params.terminal && !params.agent) {
    throw new OrchestrationError(
      'agent_unconfigured',
      'A configured --agent is required when remote worker-start creates a terminal.'
    )
  }
}

export async function prepareLocalWorkerStart(args: {
  params: WorkerStartInput
  createsWorktree: boolean
  runtime: OrcaRuntimeService
  openCodeModelLaunchSupported?: boolean
}): Promise<{ agent: TuiAgent | undefined; launch: WorkerStartLaunch }> {
  const { params, createsWorktree, runtime } = args
  assertWorkerLaunchPreferencesCreateTerminal(params)
  if (params.terminal && params.agent) {
    throw new OrchestrationError('invalid_argument', TERMINAL_WITH_AGENT_REFUSAL)
  }
  if (createsWorktree && params.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal cannot combine with new-worktree creation.'
    )
  }
  if (!createsWorktree && (params.name || params.repo || params.baseBranch || params.setup)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Creation and setup options apply only to new-child or new-top-level worktrees.'
    )
  }
  return resolveWorkerStartAgent({
    runtime,
    openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
    createsWorktree,
    terminal: params.terminal,
    agent: params.agent,
    model: params.model,
    effort: params.effort,
    serviceTier: params.serviceTier,
    worktree: createsWorktree ? undefined : params.worktree,
    inheritedLaunchPreferences: params.inheritedLaunchPreferences,
    missingAgentMessage: 'A configured --agent is required when worker-start creates a terminal.'
  })
}

export async function prepareFederationAttachmentWorkerStart(args: {
  params: FederationAttachStartInput
  createsWorktree: boolean
  runtime: OrcaRuntimeService
  openCodeModelLaunchSupported?: boolean
}): Promise<{ agent: TuiAgent | undefined; launch: WorkerStartLaunch }> {
  const { params, createsWorktree, runtime } = args
  assertWorkerLaunchPreferencesCreateTerminal(params)
  if (createsWorktree && !params.repo) {
    throw new OrchestrationError(
      'invalid_argument',
      'A remote new-top-level worktree requires an explicit --repo.'
    )
  }
  if (createsWorktree && params.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--terminal cannot combine with remote new-worktree creation.'
    )
  }
  if (
    !createsWorktree &&
    (params.name || params.repo || params.baseBranch || params.setup || params.setupSource)
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'Creation and setup options apply only to remote new-top-level worktrees.'
    )
  }
  if (params.terminal && params.agent) {
    throw new OrchestrationError('invalid_argument', TERMINAL_WITH_AGENT_REFUSAL)
  }
  return resolveWorkerStartAgent({
    runtime,
    openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
    createsWorktree,
    surface: 'terminal',
    terminal: params.terminal,
    agent: params.agent,
    model: params.model,
    effort: params.effort,
    serviceTier: params.serviceTier,
    worktree: createsWorktree ? undefined : params.worktree,
    missingAgentMessage:
      'A configured --agent is required when federated worker-start creates a terminal.'
  })
}

async function resolveWorkerStartAgent(args: {
  runtime: OrcaRuntimeService
  openCodeModelLaunchSupported?: boolean
  createsWorktree: boolean
  surface?: AgentLaunchSurface
  terminal?: string
  agent?: string
  model?: string
  effort?: string
  serviceTier?: string
  worktree?: string
  inheritedLaunchPreferences?: boolean
  missingAgentMessage: string
}): Promise<{ agent: TuiAgent | undefined; launch: WorkerStartLaunch }> {
  const agent = args.agent
    ? isTuiAgent(args.agent)
      ? args.agent
      : args.runtime.resolveOrchestrationAgentLauncher?.(args.agent)
    : undefined
  if (!args.terminal && !agent) {
    const { disabledTuiAgents } = args.runtime.getClientSettings()
    const enabled = TUI_AGENT_AUTO_PICK_ORDER.filter((id) =>
      isTuiAgentEnabled(id, disabledTuiAgents)
    )
    if (!enabled.length) {
      throw new OrchestrationError('agent_unconfigured', args.missingAgentMessage)
    }
    const detected = await detectHostAgentsForHint(args.runtime)
    if (detected !== null) {
      const agents = listedAgentIds({ detected, disabled: disabledTuiAgents })
      throw new OrchestrationError(
        'agent_unconfigured',
        agents.length
          ? `${args.missingAgentMessage} Pass --agent with one of: ${agents.join(', ')}.`
          : args.missingAgentMessage
      )
    }
    throw new OrchestrationError(
      'agent_unconfigured',
      `${args.missingAgentMessage} Pass --agent with one of the enabled agents: ${enabled.join(', ')}.`
    )
  }
  if (agent) {
    args.runtime.validateOrchestrationAgentLauncher(agent)
    const launch = resolveWorkerLaunchPreferences({
      agent,
      openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
      createsWorktree: args.createsWorktree,
      ...(args.surface ? { surface: args.surface } : {}),
      model: args.model,
      effort: args.effort,
      serviceTier: args.serviceTier,
      inheritedLaunchPreferences: args.inheritedLaunchPreferences
    })
    if (launch.preferences?.serviceTier && launch.preferences.model) {
      try {
        await assertCodexLaunchTier(
          args.runtime,
          launch.preferences.model,
          launch.preferences.serviceTier,
          args.worktree
        )
      } catch (error) {
        if (
          !args.inheritedLaunchPreferences ||
          !(error instanceof OrchestrationError) ||
          error.code !== 'invalid_argument'
        ) {
          throw error
        }
        return {
          agent,
          launch: {
            preferences: undefined,
            receipt: createWorkerLaunchReceipt({ agent }),
            warning: formatDroppedInheritedLaunchWarning(launch.preferences, error.message)
          }
        }
      }
    }
    return { agent, launch }
  }
  return {
    agent: undefined,
    launch: {
      preferences: undefined,
      receipt: createWorkerLaunchReceipt({ agent: null })
    }
  }
}
