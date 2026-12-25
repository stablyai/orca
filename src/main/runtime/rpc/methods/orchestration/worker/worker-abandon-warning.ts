import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'

/** Abandon closes nothing, and afterwards no orchestration verb will: name the command that does. */
export function workerAbandonWarning(args: {
  dispatchId: string
  agentHandle: string | null
  /** The paired server the terminal is on, as the reader's CLI names it. */
  environment?: string
}): string {
  const { dispatchId, agentHandle, environment } = args
  const isChat = isStructuredWorkerHandle(agentHandle) || parseOrcaSessionAddress(agentHandle)
  const server = environment ? ` --environment ${environment}` : ''
  const stop = isChat
    ? 'stop it from its chat in Orca'
    : agentHandle
      ? `run \`orca terminal close --terminal ${agentHandle}${server}\``
      : 'close its terminal in Orca'
  return (
    'Abandoning did not stop the agent: it may still be running and changing files in its workspace. ' +
    `Check it with \`orca orchestration worker-read --dispatch ${dispatchId}\`; to stop it, ${stop}. ` +
    'worker-stop cannot stop it any more; to cancel a live worker, run worker-stop instead of worker-abandon.'
  )
}
