import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { OrchestrationCheckResult } from '#shared/orchestration/mailbox/orchestration-check-output'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { projectWorkerListFleet } from './worker/fleet/worker-list-projection'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import {
  orchestrationReader,
  readUntilAborted
} from '../../../orchestration/db/reader-worker/orchestration-reader-client'
import type { WorkerTerminalListRow } from '../../../orchestration/db/worker-terminal/worker-terminal-list-page-read'

// Only an empty check sees the whole mailbox, so only it says to stop.
const AWAIT_WAKE = "Orca wakes you when workers report; end your turn when you're done."
const CODE_WORK_TIP =
  'Tell your owner once: another agent does this in the background, and they can ask you to make code changes yourself.'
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
  const bounded = readUntilAborted(read, deadline)
  reads.set(runId, bounded)
  void read.finally(() => reads.delete(runId)).catch(() => {})
  return bounded
}

const ReadyWorkerStart = lazyZodSchema(() =>
  z.looseObject({
    state: z.literal('ready'),
    next: z.string().optional(),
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

export function withWorkerStartNext<T>(
  receipt: T,
  /** Set when an older execution host will not report this worker's turn stops. */
  silentHost?: { name: string; dispatchId: string; cli: string }
): T {
  const ready = ReadyWorkerStart.safeParse(receipt)
  if (!ready.success) {
    return receipt
  }
  const next = silentHost
    ? `${AWAIT_WAKE} ${silentHost.name} cannot report a worker that stops without worker_done, so if no report arrives, run \`${silentHost.cli} orchestration worker-show --dispatch ${silentHost.dispatchId}\`.`
    : AWAIT_WAKE
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a loose schema's output keeps every field of `receipt`.
  return { ...ready.data, next } satisfies AddedReplyField<WorkerStartReceipt, 'next'> as T &
    typeof ready.data
}

/** Adds the one-time tip to a ready start's receipt, if `claim` wins it. */
export async function withCodeWorkTipNext<T>(
  receipt: T,
  claim: () => Promise<boolean>
): Promise<T> {
  const ready = ReadyWorkerStart.safeParse(receipt)
  if (!ready.success || !(await claim())) {
    return receipt
  }
  const { next } = ready.data
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a loose schema's output keeps every field of `receipt`.
  return {
    ...ready.data,
    next: next ? `${next} ${CODE_WORK_TIP}` : CODE_WORK_TIP
  } satisfies AddedReplyField<WorkerStartReceipt, 'next'> as T & typeof ready.data
}

export async function withRunCheckNext(
  runtime: OrcaRuntimeService,
  result: OrchestrationCheckResult
): Promise<OrchestrationCheckResult> {
  // A batch is capped, so a take that leaves unread mail behind is the one case that needs another check.
  const taken = TakenRunCheck.safeParse(result)
  if (taken.success) {
    return withTakenRunCheckNext(
      runtime.parts.orchestration.getOrchestrationDb(),
      result,
      taken.data.runId
    )
  }
  const empty = EmptyRunCheck.safeParse(result)
  return empty.success && (await awaitsWorkerReports(runtime, empty.data.runId))
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a loose schema's output keeps every field of `result`.
      ({ ...empty.data, next: AWAIT_WORKER_REPORTS } as typeof result & typeof empty.data)
    : result
}

export function withTakenRunCheckNext<T>(
  db: OrchestrationDb,
  result: T,
  runId: string,
  hasMoreUnread?: () => boolean
): T {
  const more = hasMoreUnread
    ? hasMoreUnread()
    : db.runDeliveries.getUnreadRunMailbox(runId, 1).length > 0
  return more ? { ...result, next: MORE_MAIL } : result
}

/** A question arrives in a batch the caller has not finished handling. */
export function withAnswerNext<T extends object>(receipt: T): T & { next: string } {
  return { ...receipt, next: FINISH_MAILBOX }
}

/** A worker still runs and worker-list owes no action: each running worker's stop or exit sends mail. */
async function awaitsWorkerReports(runtime: OrcaRuntimeService, runId: string): Promise<boolean> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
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
