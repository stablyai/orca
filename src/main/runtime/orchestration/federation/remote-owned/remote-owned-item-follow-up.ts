import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import { remoteServerName } from './remote-owned-reads'

/** `send --item` to a worker a paired server runs is refused here, before any forward: item
 *  numbers are this computer's, so the server's store would miss the item or find another. */
export async function refuseRemoteItemFollowUp(
  runtime: OrcaRuntimeService,
  method: string,
  target: { link: { environment_id: string }; dispatchId?: string },
  item: unknown
): Promise<void> {
  if (method !== 'orchestration.send' || !target.dispatchId || typeof item !== 'string' || !item) {
    return
  }
  const server = await remoteServerName(runtime, target.link.environment_id)
  throw new OrchestrationError(
    'invalid_argument',
    `Dispatch ${target.dispatchId} runs on ${server}, which can't take a follow-up for item ${item}, so nothing was sent: start one on this computer with \`orchestration worker-start --item ${item}\`.`,
    { effectsApplied: false }
  )
}
