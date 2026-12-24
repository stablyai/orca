import { z } from 'zod'
import { lazyZodSchema } from '../../../../../../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import {
  getRemoteRunLink,
  type RemoteRunLinkRow
} from '../../../../../orchestration/db/remote-owned/remote-run-links'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal
} from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { federationLeases } from './worker-move-leases'
import { ARCHIVE_HERE, relayLatestTurn } from './session-archive-relay'

type Pull = { running: boolean; again: boolean }
// The host packs a turn after its rest report leaves: look again until a newer turn is here. A host
// that sleeps before any of these finds it resumes from the newest turn this Orca holds.
// Early retries: the rest mail can arrive while the host is still packing that turn, and a host
// lost in the next seconds would leave no copy to resume from.
const PULL_DELAYS_MS = [0, 2_000, 5_000, 15_000, 45_000, 120_000, 300_000]
const pulls = new Map<string, Pull>()

/**
 * A worker on a paired server sent mail (its rest report among it): copy its newest archived turn
 * to this Orca, so the work can resume elsewhere if that host sleeps or is lost. Nothing is copied
 * when both share one archive root; a host that archives nothing answers with nothing to copy.
 */
export function pullRemoteTurnAfterMail(
  runtime: OrcaRuntimeService,
  conversationId: string,
  payload: string
): void {
  const ref = workerOf(payload)
  const db = runtime.getOrchestrationDb()
  const link = ref ? getRemoteRunLink(db, conversationId) : undefined
  const record = ref ? getRemoteDispatch(db, ref.dispatchId) : undefined
  // Only a worker this Orca placed through that very link, for that Task.
  if (
    !ref ||
    !link ||
    record?.conversation_id !== link.conversation_id ||
    record.task_id !== ref.taskId
  ) {
    return
  }
  settleRestartedLease(runtime, ref.dispatchId, record)
  const pull = pulls.get(ref.dispatchId)
  if (pull) {
    pull.again = true
    return
  }
  const started: Pull = { running: true, again: false }
  pulls.set(ref.dispatchId, started)
  void (async () => {
    try {
      do {
        started.again = false
        await pullUntilNewer(runtime, ref, link)
      } while (started.again)
    } finally {
      pulls.delete(ref.dispatchId)
    }
  })()
}

/** Mail from a still-active worker its server restarted: the server resumed it in place. */
function settleRestartedLease(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  record: Parameters<typeof isRemoteDispatchTerminal>[0]
): void {
  const leases = federationLeases(runtime)
  const lease = leases?.getDispatchLease(dispatchId)
  // A worker the restart lost settles first (its failed state imports before its last mail).
  if (
    leases &&
    lease?.state === 'restarted' &&
    lease.resolution === null &&
    !isRemoteDispatchTerminal(record)
  ) {
    leases.resolve(dispatchId, { kind: 'resumed', at: new Date().toISOString() })
  }
}

async function pullUntilNewer(
  runtime: OrcaRuntimeService,
  ref: { taskId: string; dispatchId: string },
  link: RemoteRunLinkRow
): Promise<void> {
  let held: number | null | undefined
  for (const delay of PULL_DELAYS_MS) {
    await new Promise((resolve) => setTimeout(resolve, delay).unref?.())
    const result = await relayLatestTurn(
      runtime,
      ref,
      { kind: 'server', link },
      ARCHIVE_HERE
    ).catch(() => null)
    if (result) {
      // The turn held before this mail is the baseline; a later one is this rest's.
      held ??= result.heldTurn
      if (held === null || result.turn > held) {
        return
      }
    }
  }
}

const MailOfWorker = lazyZodSchema(() =>
  z.object({ dispatchId: z.string().min(1), taskId: z.string().min(1) })
)

function workerOf(payload: string): { taskId: string; dispatchId: string } | null {
  try {
    const parsed = MailOfWorker.safeParse(JSON.parse(payload))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
