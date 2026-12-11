// Orca Cloud: a worker's server may be a cloud workspace that sleeps. These wrap remote-owned-reads so
// remote-owned-route.ts wakes it (and checks its agent's sign-in) before asking it anything.
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { isOrchestrationMutation } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import type { OrchestrationMethodAccessDeclaration } from '../../../rpc/methods/orchestration/access/orchestration-method-access'
import { prepareCloudWorkerServer } from '../../../../cloud-workspaces/cloud-worker-server-prep'
import { paramsForServer } from './remote-owned-answers'
import { remoteServerName, type ReadsRuntime } from './remote-owned-reads'

// Re-exported so remote-owned-route.ts takes its reads from one line (it sits at max-lines).
export { remoteWorkerShow } from './remote-owned-reads'

/** The `--on` server for a call; a start there first wakes an Orca Cloud workspace and checks its agent. */
export async function preparedWorkerServer(
  runtime: Pick<ReadsRuntime, 'resolveOrchestrationWorkerServer'>,
  on: string,
  method: string,
  values: Record<string, unknown>
): Promise<Awaited<ReturnType<OrcaRuntimeService['resolveOrchestrationWorkerServer']>>> {
  const server = await runtime.resolveOrchestrationWorkerServer(on)
  if (method === 'orchestration.workerStart') {
    const agent = typeof values.agent === 'string' && values.agent !== '' ? values.agent : undefined
    await prepareCloudWorkerServer({
      environmentId: server.environmentId,
      serverName: server.name,
      agent
    })
  }
  return server
}

/** remoteServerName for a forward; a send or stop first wakes a worker's slept Orca Cloud workspace. */
export async function wokenRemoteServerName(
  runtime: Pick<ReadsRuntime, 'resolveOrchestrationWorkerServer'>,
  environmentId: string,
  method: string,
  access: OrchestrationMethodAccessDeclaration,
  values: Record<string, unknown>
): Promise<string> {
  const server = await remoteServerName(runtime, environmentId)
  if (isOrchestrationMutation(method, paramsForServer(access, values))) {
    await prepareCloudWorkerServer({ environmentId, serverName: server })
  }
  return server
}
