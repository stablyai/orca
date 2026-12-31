import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { ORCHESTRATION_WORKER_STOP_HELPERS_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import {
  HelperStopOutcome,
  type WorkerStopReceipt
} from '#shared/orchestration/workers/orchestration-worker-stop-receipt'

export const RemoteCapabilities = lazyZodSchema(() =>
  z.object({ capabilities: z.array(z.string()).optional() })
)

export const RemoteStopReceipt = lazyZodSchema(() =>
  z.object({
    state: z.string(),
    alreadySettled: z.boolean(),
    processAction: z.string(),
    close: z.unknown().optional(),
    reason: z.string().optional(),
    lastError: z.string().nullable().optional(),
    helpers: z.unknown().optional()
  })
)
export type RemoteStopReceipt = z.infer<typeof RemoteStopReceipt>

/** Helpers the worker's host stopped under it; an older host stops none, so say so. */
export function remoteHelpers(
  remote: RemoteStopReceipt,
  status: z.infer<typeof RemoteCapabilities>,
  serverName: string
): Pick<WorkerStopReceipt, 'helpers' | 'helperWarning' | 'helperStopError'> {
  if (!status.capabilities?.includes(ORCHESTRATION_WORKER_STOP_HELPERS_RUNTIME_CAPABILITY)) {
    return {
      helperWarning: `${serverName} runs an older Orca that leaves helpers this worker started there running; update it to stop them with the worker.`
    }
  }
  if (remote.helpers !== undefined && !Array.isArray(remote.helpers)) {
    return { helperStopError: `${serverName} returned a helper list this Orca cannot read.` }
  }
  const items = remote.helpers ?? []
  return items.length ? { helpers: items.map(readRemoteHelper) } : {}
}

const RemoteHelper = lazyZodSchema(() =>
  unwrapLazyZodSchema(HelperStopOutcome).extend({ outcome: z.string() })
)

/** A host newer than this home may report an outcome it does not know; never claim that stopped. */
function readRemoteHelper(item: unknown): HelperStopOutcome {
  const helper = RemoteHelper.safeParse(item)
  if (!helper.success) {
    return {
      dispatchId: 'unknown',
      creatorDispatchId: 'unknown',
      outcome: 'unconfirmed',
      lastError: 'The host reported a helper this Orca cannot read.'
    }
  }
  const outcome = HelperStopOutcome.shape.outcome.safeParse(helper.data.outcome)
  return outcome.success
    ? { ...helper.data, outcome: outcome.data }
    : {
        ...helper.data,
        outcome: 'unconfirmed',
        lastError: `The host reported ${helper.data.outcome}.`
      }
}
