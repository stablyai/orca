import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  THIS_COMPUTER,
  workerAgentNotInstalledMessage
} from '../../../../../../orchestration/workers/launch/worker-agent-computer-words'
import {
  joinWorkerStartWarnings,
  settleWorkerLaunchPreferencesForMode
} from './worker-launch-preferences'
import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { OrchestrationWorkerLaunchReceipt } from './worker-launch-preferences'
import { agentLaunchQuotingShell } from '#shared/agent-launch/startup/agent-launch-runtime'
import { resolveAgentStartupPlanInputs } from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  withCopilotWorkerContext,
  CopilotContextConflict
} from '#shared/agent-launch/startup/automation-extra-agent-args'
import { structuredAgentCommandPlan } from '#shared/agent-launch/startup/tui-agent-launch-command-override'
import { structuredAgentConfiguredArgs } from '../../../../../../../native-chat/agent-launch/structured-agent-configured-args'
import { resolveCopilotUserLaunchArgs } from '../../../../../../../copilot/copilot-acp-user-launch-args'
import {
  newWorktreeLaunchScope,
  resolveAgentLaunchRuntime
} from '../../../../../../terminal/launch/agent-launch-scope-runtime'
import { chatWorkerMode } from '../../../chat-assignee-admission'
import { lineageModeForResolvedAgent } from '../worker-chat-lineage'
import type { WorkerStartInput } from '../worker-start-input'
import type { OrcaSessionId } from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import { resolveWorkerStartModeOnHost } from '../../../structured-workers/orchestration-worker-start-mode'
import { structuredAgentChatProgramInstalled } from '../../../../../../agent-session/launch/structured-agent-availability'

export const WORKER_AGENT_UNAVAILABLE = 'worker_agent_unavailable'

export async function preflightWorkerLaunchMode(
  args: Omit<Parameters<typeof lineageModeForResolvedAgent>[2], 'agent' | 'params'> & {
    runtime: OrcaRuntimeService
    mode: WorkerStartModeReceipt
    agent: TuiAgent | undefined
    params: WorkerStartInput
    resolvedWorktree?: { id: string; repoId: string }
    creationTarget?: { repoSelector: string }
    chat: OrcaSessionId | null
    reopensTerminal?: true
    resolvedLaunch: {
      launch: {
        preferences: AgentLaunchPreferences | undefined
        receipt: OrchestrationWorkerLaunchReceipt
      }
      warning?: string
    }
  }
) {
  const decided = lineageModeForResolvedAgent(args.runtime, args.mode, args)
  const mode = chatWorkerMode(
    await preflightWorkerAgentOnHost({
      runtime: args.runtime,
      agent: args.agent,
      resolvedWorktree: args.resolvedWorktree,
      creationTarget: args.creationTarget,
      terminal: args.params.terminal,
      mode: decided
    }),
    args.chat
  )
  if (args.params.copilotContext) {
    await preflightCopilotContext(args.runtime, args.params.copilotContext, mode.mode, args)
  }
  const settled = settleWorkerLaunchPreferencesForMode(
    args.agent,
    args.reopensTerminal ? 'terminal' : mode.mode,
    args.params.inheritedLaunchPreferences,
    args.resolvedLaunch.launch,
    args.resolvedLaunch.warning
  )
  return { mode, launch: settled.launch, warning: joinWorkerStartWarnings(settled.warning) }
}

async function preflightCopilotContext(
  runtime: OrcaRuntimeService,
  context: NonNullable<WorkerStartInput['copilotContext']>,
  mode: WorkerStartModeReceipt['mode'],
  target: { resolvedWorktree?: { id: string }; creationTarget?: { repoSelector: string } }
) {
  const store = runtime.requireStore()
  const settings = store.getSettings()
  const { catalog } = runtime.parts
  // A newly created workspace can still fall back to a terminal.
  const scope = target.creationTarget
    ? newWorktreeLaunchScope(
        await catalog.resolveRepoSelector(target.creationTarget.repoSelector),
        settings
      )
    : mode === 'terminal' && target.resolvedWorktree
      ? await catalog.resolveTerminalWorkspaceLaunchScope(`id:${target.resolvedWorktree.id}`)
      : undefined
  const launch = scope && resolveAgentLaunchRuntime(store, scope, undefined, 'copilot')
  try {
    if (mode === 'structured') {
      const saved = structuredAgentConfiguredArgs('copilot', settings)
      const configured = settings.agentCmdOverrides?.copilot?.trim() ?? ''
      const command = structuredAgentCommandPlan(configured, process.platform)
      if (configured && !command) {
        throw new CopilotContextConflict('Check the saved GitHub Copilot Command for shell syntax.')
      }
      resolveCopilotUserLaunchArgs(
        withCopilotWorkerContext(saved, context, command?.prefixArgs ?? [])
      )
    }
    if (launch) {
      resolveAgentStartupPlanInputs({
        agent: 'copilot',
        settings,
        platform: launch.platform,
        isRemote: Boolean(scope?.connectionId),
        shell: agentLaunchQuotingShell(launch),
        copilotContext: context
      })
    }
  } catch (error) {
    const reason =
      error instanceof CopilotContextConflict
        ? error.message
        : 'Check GitHub Copilot Command and Arguments in Settings.'
    throw new OrchestrationError(
      'invalid_argument',
      `${reason} To keep the saved setting, omit the worker --context override.`,
      { effectsApplied: false }
    )
  }
}

/** A paired server's not-installed refusal, naming the server as this Orca calls it. */
export function nameRefusingComputer(error: unknown, computer: string): unknown {
  const data =
    error instanceof OrchestrationError &&
    error.code === WORKER_AGENT_UNAVAILABLE &&
    typeof error.data === 'object' &&
    error.data !== null
      ? error.data
      : null
  const agent = data && 'agent' in data ? data.agent : undefined
  return data && 'reason' in data && data.reason === 'not_installed' && isTuiAgent(agent)
    ? new OrchestrationError(
        WORKER_AGENT_UNAVAILABLE,
        workerAgentNotInstalledMessage(agent, computer),
        data
      )
    : error
}

type PreflightRuntime = Pick<
  OrcaRuntimeService,
  'getStructuredAgentSessionCreateSupport' | 'detectProjectLaunchContext'
> &
  Partial<Pick<OrcaRuntimeService, 'requireStore'>>

/**
 * Settle the worker's mode, and that its agent can run, on the computer that runs it, before any
 * workspace exists. A new workspace is checked through the repo it will be created in, which runs
 * where the workspace will; the created workspace is checked again once it exists.
 */
export async function preflightWorkerAgentOnHost(args: {
  runtime: PreflightRuntime
  mode: WorkerStartModeReceipt
  agent: TuiAgent | undefined
  resolvedWorktree?: { id: string; repoId: string }
  creationTarget?: { repoSelector: string }
  /** `--terminal` hands the task to an agent already running there. */
  terminal?: string
}): Promise<WorkerStartModeReceipt> {
  const { runtime, agent, creationTarget } = args
  const place = args.resolvedWorktree ? { worktreeId: args.resolvedWorktree.id } : creationTarget
  // The chat check adds "new enough" for chats; a too-old CLI falls back or refuses there.
  const mode = await resolveWorkerStartModeOnHost(runtime, args.mode, place, agent)
  const repoSelector = creationTarget?.repoSelector ?? args.resolvedWorktree?.repoId
  // Installed is checked for every mode: a chat check alone never proves the CLI is there.
  await refuseUninstalledWorkerAgent(runtime, {
    agent,
    repoSelector,
    terminal: args.terminal,
    mode: mode.mode
  })
  return mode
}

/** Every worker start's installed-agent check, before any workspace, terminal or Dispatch exists. An
 *  unreadable host (an unserved SSH target, a folder without one repo) is left to the launch. */
export async function refuseUninstalledWorkerAgent(
  runtime: Pick<OrcaRuntimeService, 'detectProjectLaunchContext'> &
    Partial<Pick<OrcaRuntimeService, 'requireStore'>>,
  target: {
    agent: TuiAgent | undefined
    repoSelector: string | undefined
    terminal?: string
    mode?: 'structured' | 'terminal'
  }
): Promise<void> {
  const { agent, repoSelector } = target
  if (!agent || target.terminal || !repoSelector) {
    return
  }
  const context = await runtime.detectProjectLaunchContext(repoSelector, agent).catch(() => null)
  if (!context || context.agents.includes(agent)) {
    return
  }
  // Chat-only installs (e.g. official `dsh` without `dsh-tui`) still satisfy structured workers on the native host.
  const localChatHost =
    target.mode === 'structured' &&
    context.executionContext.kind === 'host' &&
    context.executionContext.projectRuntime.status === 'resolved' &&
    context.executionContext.projectRuntime.runtime.kind !== 'wsl'
  const requireStore = runtime.requireStore
  if (
    localChatHost &&
    typeof requireStore === 'function' &&
    (await structuredAgentChatProgramInstalled(agent, {
      requireStore: () => requireStore.call(runtime)
    }))
  ) {
    return
  }
  throw new OrchestrationError(
    WORKER_AGENT_UNAVAILABLE,
    workerAgentNotInstalledMessage(agent, THIS_COMPUTER),
    { effectsApplied: false, agent, reason: 'not_installed' }
  )
}
