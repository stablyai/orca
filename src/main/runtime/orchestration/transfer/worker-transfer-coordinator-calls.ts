import type { RpcContext } from '../../rpc/core'

// Transfers are the Run's coordinator's to run, whatever host the named worker is on: it asks that host to pack.
const COORDINATOR_RUN_CALLS: ReadonlySet<string> = new Set([
  'orchestration.workerShare',
  'orchestration.workerSendFiles',
  'orchestration.workerTransferList'
])

/** A paired Orca's call, or a transfer: it runs on this Orca, never forwarded to a worker's server. */
export function runsOnThisOrca(
  ctx: Pick<RpcContext, 'orchestrationCaller'>,
  method: string
): boolean {
  return ctx.orchestrationCaller?.kind === 'peer' || COORDINATOR_RUN_CALLS.has(method)
}
