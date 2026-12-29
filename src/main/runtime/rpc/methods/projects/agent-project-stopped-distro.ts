import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { isAgentCommand } from '../../callers/agent-command'
import type { RpcContext } from '../../core'
import {
  newProjectPlaces,
  refuseStartInStoppedDistro
} from '../workspaces/agent-start-stopped-distro'

/** Adding a project opens its folder, which starts a stopped WSL distro. */
export async function refuseAgentProjectInStoppedDistro(
  context: RpcContext,
  path: string,
  hostId?: ExecutionHostId
): Promise<void> {
  if (parseExecutionHostId(hostId)?.kind !== 'ssh' && (await isAgentCommand(context))) {
    await refuseStartInStoppedDistro('This folder is in', () =>
      newProjectPlaces(context.runtime, path)
    )
  }
}
