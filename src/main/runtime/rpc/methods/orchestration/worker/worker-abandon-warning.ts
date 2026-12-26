import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { WorkerDispatchRow } from '../../../../orchestration/db/orchestration-records'
import {
  decideWorkerTerminalRelease,
  type WorkerTerminalResourceRow
} from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { abandonedStopTarget } from './worker-stop'

export function workerAbandonWarning(args: {
  db: OrchestrationDb
  worker: WorkerDispatchRow
  resource?: WorkerTerminalResourceRow
  peer: boolean
}): string {
  const { db, worker, resource, peer } = args
  const { dispatch_id: dispatchId, agent_terminal_handle: agentHandle } = worker
  const release = resource && decideWorkerTerminalRelease(resource)
  const warning =
    'Abandoning did not stop the agent. It may still be running and changing files in its workspace. ' +
    `Check it with \`orca orchestration worker-read --dispatch ${dispatchId}\`. `
  if (release?.action === 'retained') {
    return `${warning}Leave this terminal for its owner to close.`
  }
  const target = abandonedStopTarget(db, worker)
  if (target === 'chat') {
    return `${warning}Stop it from its chat in Orca.`
  }
  if (target === 'hermes') {
    return `${warning}Stop the turn in Hermes. Closing the terminal alone may leave it running.`
  }
  if (release?.action === 'proceed' && target === 'terminal') {
    const where = peer ? ' on the computer running this worker' : ''
    return `${warning}To stop it, run \`orca orchestration worker-stop --dispatch ${dispatchId}\`${where}.`
  }
  const environment = peer
    ? '<its server>'
    : db.federatedDispatches.getFederatedDispatch(dispatchId)?.environment_id
  const server = environment ? ` --environment ${environment}` : ''
  const stop = agentHandle
    ? `run \`orca terminal close --terminal ${agentHandle}${server}\``
    : 'close its terminal in Orca'
  return `${warning}To stop it, ${stop}.`
}
