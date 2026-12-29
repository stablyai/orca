import type { AgentLaunchParams } from '#shared/rpc-contract/agent-launch/agent-launch-params'
import type { RpcContext } from '../../core'
import { isAgentCommand } from '../../callers/agent-command'
import {
  creationPlaces,
  refuseStartInStoppedDistro,
  workspacePlaces
} from '../workspaces/agent-start-stopped-distro'
import { worktreeCreateRepoSelector } from '../workspaces/worktree-create-args'
import { isRecordedOperation } from './agent-launch-tab-publication'

/** An agent's launch must not boot a stopped distro; one already recorded only replays its answer. */
export async function refuseAgentLaunchInStoppedDistro(
  params: AgentLaunchParams,
  context: RpcContext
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
  await refuseStartInStoppedDistro('This agent would run in', () =>
    target.kind === 'existing'
      ? workspacePlaces(context.runtime, target.worktree)
      : creationPlaces(context.runtime, worktreeCreateRepoSelector(target.create))
  )
}
