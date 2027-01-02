import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { hasExplicitTuiLaunchCommand } from '#shared/agent-launch/startup/tui-agent-launch-command-override'
import type { AgentLaunchParams } from '#shared/rpc-contract/agent-launch/agent-launch-params'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  hostQualifiedRepoSelector,
  type RuntimeRepoSelector
} from '../../../workspaces/catalog/runtime-repo-selector'
import type { RpcContext } from '../../core'
import { isInstalledForLaunch } from '../orchestration/worker/start/launch/worker-agent-host-preflight'
import { worktreeCreateRepoSelector } from '../workspaces/worktree-create-args'
import { isRecordedOperationOnceOpen } from './agent-launch-tab-publication'

/** The shell only prints "command not found", which an agent that hands work over never reads: it
 *  takes the prompt for delivered. `worker-start` refuses the same agent. */
export async function refuseCommandLaunchOfMissingAgent(
  params: AgentLaunchParams,
  context: RpcContext,
  decidedMode: () => Promise<'structured' | 'terminal'>
): Promise<void> {
  const { agent } = params
  if (
    params.reuseTerminal ||
    !context.orchestrationCompatibilityEvidence ||
    // A workspace can run in a WSL distro that its repository doesn't name.
    process.platform === 'win32' ||
    // The user's own command can be an alias or set variables, which only the shell can tell.
    hasExplicitTuiLaunchCommand(context.runtime.parts.host.requireStore().getSettings(), agent) ||
    (await isRecordedOperationOnceOpen(params, context))
  ) {
    return
  }
  const repoSelector = await launchRepoSelector(params, context)
  if (
    !repoSelector ||
    (await isInstalledForLaunch(context.runtime, {
      agent,
      repoSelector,
      mode: await decidedMode()
    }))
  ) {
    return
  }
  const name = TUI_AGENT_DISPLAY_NAMES[agent] ?? agent
  throw new OrchestrationError(
    'agent_not_installed',
    `${name} isn't installed on the computer where it would run, so nothing was started. Pass an --agent that \`orca agent installed\` lists.`,
    { effectsApplied: false, agent, reason: 'not_installed' }
  )
}

/** Undefined for a workspace that cannot be found, which is the launch's to report, and for a folder. */
async function launchRepoSelector(
  { target }: AgentLaunchParams,
  { runtime }: RpcContext
): Promise<RuntimeRepoSelector | undefined> {
  if (target.kind === 'existing') {
    const worktree = await runtime.parts.catalog
      .showManagedWorktree(target.worktree)
      .catch(() => null)
    return worktree ? hostQualifiedRepoSelector(worktree.repoId, worktree.hostId) : undefined
  }
  return target.kind === 'create-worktree' ? worktreeCreateRepoSelector(target.create) : undefined
}
