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
  resolveWorkerLaunchPreferences
} from './worker-launch-preferences'
import type { WorkerStartInput } from '../worker-start-input'
import { CLAUDE_LAUNCH_ACCOUNT_AGENT_REFUSAL } from '../../../../../../../agent-launch/agent-launch-claude-account'

type WorkerStartLaunch = ReturnType<typeof resolveWorkerLaunchPreferences> & {
  /** `--account`: the saved Claude account this worker's chat runs on. */
  claudeAccountId?: string
}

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

/** Flags naming something on this computer, refused beside --on before any effect. */
export function refuseLocalOnlyFlagsWithOn(params: {
  account?: string
  origin?: unknown
  on?: string
}): void {
  // `--account` names an account on this computer; a remote server keeps its own accounts.
  if (params.account && params.on) {
    throw new OrchestrationError(
      'invalid_argument',
      "--account can't be combined with --on: it names a Claude account saved on this computer. No effects were applied.",
      { effectsApplied: false }
    )
  }
  if (params.origin !== undefined && params.on) {
    throw new OrchestrationError(
      'invalid_argument',
      "--item can't be combined with --on: worker-start --item starts workers on this computer, where the item is. No effects were applied.",
      { effectsApplied: false }
    )
  }
}

/** `--account` starts a new Claude chat; a reused terminal keeps the account it runs on. */
function withClaudeLaunchAccount(
  prepared: { agent: TuiAgent | undefined; launch: WorkerStartLaunch },
  params: Pick<WorkerStartInput, 'account' | 'terminal'>
): { agent: TuiAgent | undefined; launch: WorkerStartLaunch } {
  if (!params.account) {
    return prepared
  }
  if (params.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--account starts a new chat on that account; --terminal continues the agent already running there on its own account. Omit one of them.'
    )
  }
  if (prepared.agent !== 'claude') {
    throw new OrchestrationError('invalid_argument', CLAUDE_LAUNCH_ACCOUNT_AGENT_REFUSAL)
  }
  return { ...prepared, launch: { ...prepared.launch, claudeAccountId: params.account } }
}

export async function prepareLocalWorkerStart(args: {
  params: WorkerStartInput
  createsWorktree: boolean
  runtime: OrcaRuntimeService
  openCodeModelLaunchSupported?: boolean
  listedEfforts?: readonly string[]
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
  const prepared = await resolveWorkerStartAgent({
    runtime,
    openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
    createsWorktree,
    terminal: params.terminal,
    agent: params.agent,
    model: params.model,
    effort: params.effort,
    listedEfforts: args.listedEfforts,
    inheritedLaunchPreferences: params.inheritedLaunchPreferences,
    missingAgentMessage: 'A configured --agent is required when worker-start creates a terminal.'
  })
  return withClaudeLaunchAccount(prepared, params)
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
  return resolveWorkerStartAgent({
    runtime,
    openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
    createsWorktree,
    surface: 'terminal',
    terminal: params.terminal,
    agent: params.agent,
    model: params.model,
    effort: params.effort,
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
  listedEfforts?: readonly string[]
  inheritedLaunchPreferences?: boolean
  missingAgentMessage: string
}): Promise<{ agent: TuiAgent | undefined; launch: WorkerStartLaunch }> {
  const agent = args.agent
    ? isTuiAgent(args.agent)
      ? args.agent
      : args.runtime.parts.workers.resolveOrchestrationAgentLauncher(args.agent)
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
    args.runtime.parts.workers.validateOrchestrationAgentLauncher(agent)
    const launch = resolveWorkerLaunchPreferences({
      agent,
      openCodeModelLaunchSupported: args.openCodeModelLaunchSupported,
      createsWorktree: args.createsWorktree,
      ...(args.surface ? { surface: args.surface } : {}),
      model: args.model,
      effort: args.effort,
      listedEfforts: args.listedEfforts,
      inheritedLaunchPreferences: args.inheritedLaunchPreferences
    })
    // The command builder needs the listing that admitted this effort, or it drops the flag.
    const preferences =
      launch.preferences?.effort && args.listedEfforts
        ? { ...launch.preferences, listedEfforts: args.listedEfforts }
        : launch.preferences
    return { agent, launch: { ...launch, preferences } }
  }
  return {
    agent: undefined,
    launch: {
      preferences: undefined,
      receipt: createWorkerLaunchReceipt({ agent: null })
    }
  }
}
