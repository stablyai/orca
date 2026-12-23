import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { projectWorkerListFleet } from './worker/fleet/worker-list-projection'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { WorkerTerminalListRow } from '../../../orchestration/db/worker-terminal/worker-terminal-list-page-read'

// Only an empty check sees the whole mailbox, so only it says to stop.
const AWAIT_WAKE = "Orca wakes you when workers report; end your turn when you're done."
/** A ready start whose brief still sits behind a chat queue pause is not waking anyone yet. */
const AWAKE_HELD_NEXT =
  "The chat's last turn failed, so this task waits as a card until someone continues or resumes the chat; Orca wakes you when workers report."
const FINISH_MAILBOX = 'Finish the rest of your mail.'
const MORE_MAIL = 'More mail is waiting: run check again.'
const AWAIT_WORKER_REPORTS =
  'Orca wakes you when a worker reports. Once every worker you need is started, end your turn. Do not poll.'
export const WORKER_DONE_RECORDED_NEXT = 'Recorded. End your turn.'
// From the request, queue time included; the reader's own timeout starts only once a read runs.
const WORKER_REPORT_WAIT_READ_DEADLINE_MS = 3_000
// One read per Run in flight, withdrawn if still queued at its deadline, so optional hints never queue
// up ahead of other reads; checks that arrive meanwhile share it.
const reportWaitReads = new WeakMap<
  OrchestrationDb,
  Map<string, Promise<WorkerTerminalListRow[][]>>
>()

function reportWaitRows(db: OrchestrationDb, runId: string): Promise<WorkerTerminalListRow[][]> {
  let reads = reportWaitReads.get(db)
  if (!reads) {
    reads = new Map()
    reportWaitReads.set(db, reads)
  }
  const pending = reads.get(runId)
  if (pending) {
    return pending
  }
  const deadline = AbortSignal.timeout(WORKER_REPORT_WAIT_READ_DEADLINE_MS)
  const read = orchestrationReader().read(db, 'workerReportWaitRows', { runId }, deadline)
  // A read already running at the deadline still finishes, but no check waits for it.
  const bounded = Promise.race([
    read,
    new Promise<never>((_, reject) => {
      deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })
    })
  ])
  reads.set(runId, bounded)
  void read.finally(() => reads.delete(runId)).catch(() => {})
  return bounded
}

const ReadyWorkerStart = lazyZodSchema(() =>
  z.looseObject({
    state: z.literal('ready'),
    workerOutcome: z.never().optional(),
    /** A chat-assignee brief queued behind a chat queue pause, as `worker-follow-up` reports it. */
    heldBy: z.literal('failed_turn').optional(),
    dispatchId: z.string()
  })
)

const TakenRunCheck = lazyZodSchema(() =>
  z.looseObject({
    runId: z.string(),
    deliveryAcknowledged: z.literal(true)
  })
)

const EmptyRunCheck = lazyZodSchema(() =>
  z.looseObject({
    runId: z.string(),
    count: z.literal(0),
    cancelled: z.literal(false).optional(),
    waitInterrupted: z.never().optional()
  })
)

export function withWorkerStartNext(
  receipt: unknown,
  /** Set when an older execution host will not report this worker's turn stops. */
  silentHost?: { name: string; dispatchId: string; cli: string }
): unknown {
  const ready = ReadyWorkerStart.safeParse(receipt)
  if (!ready.success) {
    return receipt
  }
  const next =
    ready.data.heldBy === 'failed_turn'
      ? `${AWAKE_HELD_NEXT} \`worker-show --dispatch ${ready.data.dispatchId}\` checks the worker's status; continuing or resuming the chat runs the task.`
      : silentHost
        ? `${AWAIT_WAKE} ${silentHost.name} cannot report a worker that stops without worker_done, so if no report arrives, run \`${silentHost.cli} orchestration worker-show --dispatch ${silentHost.dispatchId}\`.`
        : AWAIT_WAKE
  return { ...ready.data, next }
}

export async function withRunCheckNext(
  runtime: OrcaRuntimeService,
  result: unknown
): Promise<unknown> {
  // A batch is capped, so a take that leaves unread mail behind is the one case that needs another check.
  const taken = TakenRunCheck.safeParse(result)
  if (taken.success) {
    return withTakenRunCheckNext(runtime.getOrchestrationDb(), result, taken.data.runId)
  }
  const empty = EmptyRunCheck.safeParse(result)
  return empty.success && (await awaitsWorkerReports(runtime, empty.data.runId))
    ? { ...empty.data, next: AWAIT_WORKER_REPORTS }
    : result
}

export function withTakenRunCheckNext<T>(
  db: OrchestrationDb,
  result: T,
  runId: string,
  hasMoreUnread?: () => boolean
): T {
  const more = hasMoreUnread ? hasMoreUnread() : db.getUnreadRunMailbox(runId, 1).length > 0
  return more ? { ...result, next: MORE_MAIL } : result
}

/** A question arrives in a batch the caller has not finished handling. */
export function withAnswerNext<T extends object>(receipt: T): T & { next: string } {
  return { ...receipt, next: FINISH_MAILBOX }
}

/** A worker still runs and worker-list owes no action: each running worker's stop or exit sends mail. */
async function awaitsWorkerReports(runtime: OrcaRuntimeService, runId: string): Promise<boolean> {
  const db = runtime.getOrchestrationDb()
  const workers: Awaited<ReturnType<typeof projectWorkerListFleet>>['workers'] = []
  // Settled history projects to no action, so a long Run's past workers are never projected here.
  // The seed reads the whole fleet's unsettled rows, so it runs off main. The hint is optional: a read
  // that fails or misses its deadline returns the check without it.
  let slices: WorkerTerminalListRow[][]
  try {
    slices = await reportWaitRows(db, runId)
  } catch (error) {
    console.warn(`[orchestration] worker report wait read for ${runId} failed:`, error)
    return false
  }
  // Projection reads attention off main too; a failed or late read drops the hint, not the check.
  const deadline = AbortSignal.timeout(WORKER_REPORT_WAIT_READ_DEADLINE_MS)
  try {
    for (const rows of slices) {
      const fleet = await projectWorkerListFleet(runtime, rows, {
        limit: rows.length,
        completeProjection: true,
        signal: deadline
      })
      workers.push(...fleet.workers)
    }
  } catch (error) {
    console.warn(`[orchestration] worker report wait projection for ${runId} failed:`, error)
    return false
  }
  return (
    workers.some((worker) => worker.outcome === 'in_progress') &&
    workers.every((worker) => worker.nextAction.kind === 'none')
  )
}
