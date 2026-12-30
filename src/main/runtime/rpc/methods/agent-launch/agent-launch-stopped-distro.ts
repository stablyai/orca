import type {
  AgentLaunchParams,
  AgentLaunchReplayParams
} from '#shared/rpc-contract/agent-launch/agent-launch-params'
import type { RpcContext } from '../../core'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import { unnamedWslShellHoldDistro } from '../../../../daemon/providers/wsl/daemon-wsl-passive-restore-hold'
import { blockedWslDistroForPath } from '../../../../wsl/filesystem/wsl-path-blocked-distro'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { resolveAgentLaunchRuntime } from '../../../terminal/launch/agent-launch-scope-runtime'
import { isAgentCommand } from '../../callers/agent-command'
import {
  creationPlaces,
  refuseStartInStoppedDistro,
  launchScope,
  scopePlaces,
  type StartPlace
} from '../workspaces/agent-start-stopped-distro'
import { worktreeCreateRepoSelector } from '../workspaces/worktree-create-args'
import { isRecordedOperation } from './agent-launch-tab-publication'

/** An agent's launch must not boot a stopped distro; one already recorded only replays its answer. */
export async function refuseAgentLaunchInStoppedDistro(
  params: AgentLaunchParams | AgentLaunchReplayParams,
  context: RpcContext,
  opensTerminal: (params: AgentLaunchParams) => Promise<boolean>
): Promise<void> {
  const { target } = params
  if (
    // No CLI command creates one.
    target.kind === 'create-folder-workspace' ||
    isRecordedOperation(params, context) ||
    !(await isAgentCommand(context))
  ) {
    return
  }
  if (target.kind === 'create-worktree') {
    return refuseStartInStoppedDistro('This agent would run in', () =>
      creationPlaces(context.runtime, worktreeCreateRepoSelector(target.create))
    )
  }
  if (params.agent !== 'default') {
    await refuseStartInStoppedDistro('This agent would run in', () =>
      existingWorkspacePlaces(context.runtime, target.worktree, params, () => opensTerminal(params))
    )
  }
}

/** A workspace without a project runtime starts its agent in the default shell, which can be WSL's. */
async function existingWorkspacePlaces(
  runtime: OrcaRuntimeService,
  selector: string,
  { agent, reuseTerminal }: AgentLaunchParams,
  opensTerminal: () => Promise<boolean>
): Promise<StartPlace[]> {
  const scope = await launchScope(runtime, selector)
  const places = scopePlaces(runtime, scope)
  if (scope.connectionId || reuseTerminal) {
    return places
  }
  // Deciding between chat and terminal can run the agent's program in this folder.
  for (const { path, wslDistro } of places) {
    if (await blockedWslDistroForPath(path, wslDistro)) {
      return places
    }
  }
  const store = runtime.parts.host.requireStore()
  const { pty } = resolveAgentLaunchRuntime(store, scope, undefined, agent)
  if (!isWslShellName(pty.shellOverride)) {
    return places
  }
  const wslDistro =
    pty.terminalWindowsWslDistro ?? (await unnamedWslShellHoldDistro({ wslBackgroundStart: true }))
  // A chat runs without that shell. Asked only when it matters: the launch decides this again.
  return (await blockedWslDistroForPath(scope.path, wslDistro)) && (await opensTerminal())
    ? [...places, { path: scope.path, wslDistro }]
    : places
}
