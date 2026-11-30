import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { projectWorkerListFleet } from './worker/fleet/worker-list-projection'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { orchestrationReader } from '../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { WorkerTerminalListRow } from '../../../orchestration/db/worker-terminal/worker-terminal-list-page-read'

// Only an empty check sees the whole mailbox, so only it says to stop.
const AWAIT_WAKE = "Orca wakes you when workers report; end your turn when you're done."
const FINISH_MAILBOX = 'Finish the rest of your mail.'
const MORE_MAIL = 'More mail is waiting: run check again.'
const AWAIT_WORKER_REPORTS =
  'Orca wakes you when a worker reports. Once every worker you need is started, end your turn. Do not poll.'
export const WORKER_DONE_RECORDED_NEXT = 'Recorded. End your turn.'
// From the request, queue time included; the reader's own timeout starts only once a read runs.
const WORKER_REPORT_WAIT_READ_DEADLINE_MS = 3_000
// One read per Run in flight: checks that miss the deadline share it instead of queueing more.
const reportWaitReads = new Map<string, Promise<WorkerTerminalListRow[][]>>()

function reportWaitRows(db: OrchestrationDb, runId: string): Promise<WorkerTerminalListRow[][]> {
  const pending = reportWaitReads.get(runId)
  if (pending) {
    return pending
  }
  const read = orchestrationReader()
    .read(db, 'workerReportWaitRows', { runId })
    .finally(() => reportWaitReads.delete(runId))
  reportWaitReads.set(runId, read)
  return read
}

const ReadyWorkerStart = lazyZodSchema(() =>
  z.looseObject({
    state: z.literal('ready'),
    workerOutcome: z.never().optional()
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
  const next = silentHost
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

export function withTakenRunCheckNext<T>(db: OrchestrationDb, result: T, runId: string): T {
  return db.getUnreadRunMailbox(runId, 1).length > 0 ? { ...result, next: MORE_MAIL } : result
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
  // The seed reads the whole fleet's unsettled rows, so it runs off main. The hint is optional: a failed
  // read, or one still queued behind other reads at the deadline, returns the check without it.
  let slices: WorkerTerminalListRow[][] | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    slices = await Promise.race([
      reportWaitRows(db, runId),
      new Promise<undefined>((resolve) => {
        deadline = setTimeout(resolve, WORKER_REPORT_WAIT_READ_DEADLINE_MS)
      })
    ])
  } catch (error) {
    console.warn('[orchestration] worker report wait read failed:', error)
    return false
  } finally {
    clearTimeout(deadline)
  }
  if (!slices) {
    console.warn(`[orchestration] worker report wait read for ${runId} missed its deadline`)
    return false
  }
  for (const rows of slices) {
    const fleet = await projectWorkerListFleet(runtime, rows, {
      limit: rows.length,
      completeProjection: true
    })
    workers.push(...fleet.workers)
  }
  return (
    workers.some((worker) => worker.outcome === 'in_progress') &&
    workers.every((worker) => worker.nextAction.kind === 'none')
  )
}
