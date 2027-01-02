import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { refuseCodexReviewerWithoutSandbox } from '../../../../../../orchestration/workers/attach/codex-reviewer-sandbox'
import { attachedRoleOf } from '../placement/worker-placement-guards'
import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import {
  readStructuredCreateSupport,
  type CreateSupportRuntime
} from '../../../../../../../agent-launch/agent-launch-support-place'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { RuntimeHostPart } from '../../../../../../construction/runtime-host-part'
import type { WorkspaceLookupsPart } from '../../../../../../workspaces/catalog/workspace-lookups-part'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  THIS_COMPUTER,
  workerAgentNotInstalledMessage
} from '../../../../../../orchestration/workers/launch/worker-agent-computer-words'
import {
  joinWorkerStartWarnings,
  settleWorkerLaunchPreferencesForMode,
  type ResolvedWorkerLaunch
} from './worker-launch-preferences'

import { chatWorkerMode } from '../../../chat-assignee-admission'
import { withoutBotLaunchChoicesOffHost } from '../worker-bot-launch-defaults'
import { lineageModeForResolvedAgent } from '../worker-chat-lineage'
import type { WorkerStartInput } from '../worker-start-input'
import type { OrcaSessionId } from '../../../../../../../../shared/agent-session/identity/orca-session-address'
import { resolveWorkerStartModeOnHost } from '../../../structured-workers/orchestration-worker-start-mode'
import { readAntigravityConfiguredEffort } from '../../../../../../agent-session/model-catalog/antigravity-listed-efforts'
import { structuredAgentChatProgramInstalled } from '../../../../../../agent-session/launch/structured-agent-availability'

export const WORKER_AGENT_UNAVAILABLE = 'worker_agent_unavailable'

export async function preflightWorkerLaunchMode(
  args: Omit<Parameters<typeof lineageModeForResolvedAgent>[2], 'agent' | 'params'> & {
    runtime: OrcaRuntimeService
    mode: WorkerStartModeReceipt
    agent: TuiAgent | undefined
    params: WorkerStartInput
    resolvedWorktree?: { id: string; repoId: string; path: string }
    creationTarget?: { repoSelector: string }
    chat: OrcaSessionId | null
    reopensTerminal?: true
    resolvedLaunch: { launch: ResolvedWorkerLaunch; warning?: string }
  }
) {
  const resolved = args.resolvedLaunch.launch
  if (resolved.customAcpAgent) {
    const agent = resolved.customAcpAgent
    const support =
      args.resolvedWorktree &&
      (await readStructuredCreateSupport(
        args.runtime,
        { worktreeId: args.resolvedWorktree.id },
        agent,
        true
      ))
    if (!args.resolvedWorktree || !support?.supported) {
      throw new OrchestrationError(
        WORKER_AGENT_UNAVAILABLE,
        `The custom ACP agent ${agent} cannot start a chat in this workspace.`,
        { effectsApplied: false, agent, reason: support?.reason }
      )
    }
    const installed = await structuredAgentChatProgramInstalled(
      agent,
      args.runtime.parts.host,
      args.resolvedWorktree.path,
      { refreshOnMiss: true }
    )
    if (!installed) {
      throw new OrchestrationError(
        WORKER_AGENT_UNAVAILABLE,
        `Check the launch command for ${agent} in Settings → Agents. No worker was started.`,
        { effectsApplied: false, agent, reason: 'not_installed' }
      )
    }
    const mode: WorkerStartModeReceipt = {
      mode: 'structured',
      preferred: 'structured',
      reason: 'requested',
      detail: 'Started a structured chat session worker with the registered custom ACP agent.'
    }
    return { mode, launch: resolved, warning: args.resolvedLaunch.warning }
  }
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
  const worktreeId = args.resolvedWorktree?.id
  await refuseCodexReviewerWithoutSandbox({
    agent: args.agent,
    role: attachedRoleOf(args.params).attachedRole,
    launchHost: async () =>
      worktreeId
        ? args.runtime.parts.catalog.resolveAgentDetectionHost(worktreeId).catch(() => null)
        : null,
    cmdOverride: () =>
      args.runtime.parts.host.requireStore().getSettings().agentCmdOverrides?.codex,
    env: resolved.accountEnv
  })
  const settled = settleWorkerLaunchPreferencesForMode(
    args.agent,
    args.reopensTerminal ? 'terminal' : mode.mode,
    args.params.inheritedLaunchPreferences,
    mode.mode === 'terminal'
      ? await withoutBotLaunchChoicesOffHost({
          workers: args.runtime.parts.workers,
          params: args.params,
          agent: args.agent,
          launch: resolved,
          target: launchTarget(args)
        })
      : resolved,
    args.resolvedLaunch.warning
  )
  const launch =
    mode.mode === 'terminal' && !args.reopensTerminal && !args.params.inheritedLaunchPreferences
      ? await withAntigravityConfiguredEffort(args, settled.launch)
      : settled.launch
  return {
    mode,
    // Each step above may rebuild the launch; the worker's account stays whatever its preferences became.
    launch: resolved.accountEnv ? { ...launch, accountEnv: resolved.accountEnv } : launch,
    warning: joinWorkerStartWarnings(settled.warning)
  }
}

function launchTarget({
  creationTarget,
  resolvedWorktree
}: Pick<Parameters<typeof preflightWorkerLaunchMode>[0], 'creationTarget' | 'resolvedWorktree'>) {
  return creationTarget
    ? { repo: creationTarget.repoSelector }
    : { worktree: resolvedWorktree && `id:${resolvedWorktree.id}` }
}

/** A chat takes agy's configured level itself; a terminal's bare `--model` needs it spelled out. */
async function withAntigravityConfiguredEffort(
  args: Pick<
    Parameters<typeof preflightWorkerLaunchMode>[0],
    'runtime' | 'agent' | 'resolvedWorktree' | 'creationTarget'
  >,
  launch: Parameters<typeof preflightWorkerLaunchMode>[0]['resolvedLaunch']['launch']
) {
  const { model, effort } = launch.preferences ?? {}
  if (args.agent !== 'antigravity' || !model || effort) {
    return launch
  }
  const configured = await readAntigravityConfiguredEffort(args.runtime, model, async () =>
    launchTarget(args)
  )
  return configured && launch.receipt.effective
    ? {
        preferences: { ...launch.preferences, ...configured },
        receipt: {
          ...launch.receipt,
          effective: { ...launch.receipt.effective, effort: configured.effort }
        }
      }
    : launch
}

/** A paired server's not-installed refusal, naming the server as this Orca calls it. */
export function nameRefusingComputer(error: unknown, computer: string): unknown {
  // Matched by data alone: the server's answer carries this code as `runtime_error`.
  const data =
    error instanceof OrchestrationError && typeof error.data === 'object' && error.data !== null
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

type InstalledAgentRuntime = {
  parts: {
    host: Pick<RuntimeHostPart, 'requireStore'>
    catalog: Pick<WorkspaceLookupsPart, 'detectProjectLaunchContext'>
  }
}

type PreflightRuntime = InstalledAgentRuntime & CreateSupportRuntime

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
  runtime: InstalledAgentRuntime,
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
  const context = await runtime.parts.catalog
    .detectProjectLaunchContext(repoSelector, agent)
    .catch(() => null)
  if (!context || context.agents.includes(agent)) {
    return
  }
  // Chat-only installs (e.g. official `dsh` without `dsh-tui`) still satisfy structured workers on the native host.
  const localChatHost =
    target.mode === 'structured' &&
    context.executionContext.kind === 'host' &&
    context.executionContext.projectRuntime.status === 'resolved' &&
    context.executionContext.projectRuntime.runtime.kind !== 'wsl'
  if (
    localChatHost &&
    (await structuredAgentChatProgramInstalled(agent, runtime.parts.host, undefined, {
      refreshOnMiss: true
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
