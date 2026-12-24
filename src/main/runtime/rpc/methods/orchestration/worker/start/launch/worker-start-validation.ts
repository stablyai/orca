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
  createWorkerLaunchReceipt
} from './worker-launch-preferences'
import {
  resolveWorkerStartAgentLaunch,
  type WorkerStartLaunch,
  type WorkerStartTarget
} from './worker-antigravity-effort-preflight'
import type { WorkerStartInput } from '../worker-start-input'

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

function rejectCreationAndSetupOptions(
  params: {
    name?: string
    repo?: string
    baseBranch?: string
    setup?: string
    setupSource?: string
    terminal?: string
  },
  creation: { remote: boolean; selectors: readonly string[] }
): void {
  const options = [
    ...(params.name ? ['--name'] : []),
    ...(params.repo ? ['--repo'] : []),
    ...(params.baseBranch ? ['--base-branch'] : []),
    ...(params.setup ? ['--setup'] : []),
    ...(params.setupSource ? ['setupSource'] : [])
  ]
  if (options.length === 0) {
    return
  }
  const list = options.join(', ')
  const target = `${creation.remote ? 'remote ' : ''}${creation.selectors.join(' or ')} worktrees`
  const selectorHint = creation.selectors.map((selector) => `--worktree ${selector}`).join(' or ')
  const extras = [
    ...(creation.remote && !params.repo ? ['--repo <repo>'] : []),
    ...(params.terminal ? ['--agent <agent>'] : [])
  ]
  const extraText = extras.length > 0 ? ` with ${extras.join(' and ')}` : ''
  const folderRepoHint =
    creation.remote || params.repo ? '' : ' A folder workspace also needs --repo <repo>.'
  const createPrefix = params.terminal ? 'Or remove --terminal and pass' : 'Or pass'
  throw new OrchestrationError(
    'invalid_argument',
    `Creation and setup options (${list}) apply only to ${target}.`,
    {
      invalidOptions: options,
      nextSteps: [
        `Remove ${list} when reusing an existing worktree or terminal.`,
        `${createPrefix} ${selectorHint}${extraText} to create a new worktree.${folderRepoHint}`
      ]
    }
  )
}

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
  if (!createsWorktree) {
    rejectCreationAndSetupOptions(params, {
      remote: true,
      selectors: ['new-child', 'new-top-level']
    })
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
  resolveTarget?: () => Promise<WorkerStartTarget>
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
  if (!createsWorktree) {
    rejectCreationAndSetupOptions(params, {
      remote: false,
      selectors: ['new-child', 'new-top-level']
    })
  }
  const fallbackTarget = createsWorktree
    ? params.repo
      ? { repo: params.repo }
      : undefined
    : params.worktree && params.worktree !== 'current'
      ? { worktree: params.worktree }
      : undefined
  return resolveWorkerStartAgent({
    runtime,
    openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
    createsWorktree,
    terminal: params.terminal,
    agent: params.agent,
    model: params.model,
    effort: params.effort,
    inheritedLaunchPreferences: params.inheritedLaunchPreferences,
    resolveTarget: args.resolveTarget ?? (fallbackTarget ? async () => fallbackTarget : undefined),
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
  if (!createsWorktree) {
    rejectCreationAndSetupOptions(params, { remote: true, selectors: ['new-top-level'] })
  }
  if (params.terminal && params.agent) {
    throw new OrchestrationError('invalid_argument', TERMINAL_WITH_AGENT_REFUSAL)
  }
  const federatedTarget = createsWorktree
    ? params.repo
      ? { repo: params.repo }
      : undefined
    : { worktree: params.worktree }
  return resolveWorkerStartAgent({
    runtime,
    openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
    createsWorktree,
    surface: 'terminal',
    terminal: params.terminal,
    agent: params.agent,
    model: params.model,
    effort: params.effort,
    resolveTarget: federatedTarget ? async () => federatedTarget : undefined,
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
  inheritedLaunchPreferences?: boolean
  resolveTarget?: () => Promise<WorkerStartTarget>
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
    return {
      agent,
      launch: await resolveWorkerStartAgentLaunch({
        runtime: args.runtime,
        agent,
        openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
        createsWorktree: args.createsWorktree,
        surface: args.surface,
        model: args.model,
        effort: args.effort,
        inheritedLaunchPreferences: args.inheritedLaunchPreferences,
        resolveTarget: args.resolveTarget
      })
    }
  }
  return {
    agent: undefined,
    launch: {
      preferences: undefined,
      receipt: createWorkerLaunchReceipt({ agent: null })
    }
  }
}
