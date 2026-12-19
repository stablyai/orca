import { getRepoExecutionHostId } from '../../../../../../../../shared/execution-host/execution-host'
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
  if (args.params.profileSelector) {
    const selector = args.creationTarget?.repoSelector ?? args.resolvedWorktree?.repoId
    if (!selector || getRepoExecutionHostId(await args.runtime.showRepo(selector)) !== 'local') {
      throw new OrchestrationError(
        'invalid_argument',
        'Terminal profiles are local to the execution host. Choose a local workspace.',
        { effectsApplied: false }
      )
    }
  }
  const decided: WorkerStartModeReceipt = args.params.profileSelector
    ? {
        mode: 'terminal',
        preferred: 'terminal',
        reason: 'requested',
        detail: `Using terminal profile ${args.params.profileSelector}.`
      }
    : lineageModeForResolvedAgent(args.runtime, args.mode, args)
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
  const settled = settleWorkerLaunchPreferencesForMode(
    args.agent,
    args.reopensTerminal ? 'terminal' : mode.mode,
    args.params.inheritedLaunchPreferences,
    args.resolvedLaunch.launch,
    args.resolvedLaunch.warning
  )
  return { mode, launch: settled.launch, warning: joinWorkerStartWarnings(settled.warning) }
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
