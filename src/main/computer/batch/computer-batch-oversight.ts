import { randomUUID } from 'node:crypto'
import type {
  ComputerBatchApprovalRequest,
  ComputerBatchRequest,
  ComputerBatchResult,
  ComputerBatchRun,
  ComputerBatchStepEvent
} from '#shared/computer/computer-batch-types'
import { COMPUTER_BATCH_MAX_APPROVALS } from '#shared/computer/computer-batch-types'
import { RuntimeClientError } from '../runtime-client-error'
import { onComputerBatchStep } from './computer-batch-step-events'

/** What shows a running batch to the user and takes their answers. The desktop app registers one; a headless host has none. */
export type ComputerBatchOversight = {
  begin(run: { runId: string; app?: string; say?: string; stepCount: number }): void
  step(event: ComputerBatchStepEvent): void
  end(runId: string, result: ComputerBatchResult | null): void
  /** Bundle ids the user allowed. Only the user's answer to `askApproval` adds one. */
  approvedApps(): Promise<string[]>
  /** Resolves false when the user declines, stops, or does not answer. On true the app is already stored. */
  askApproval(runId: string, app: ComputerBatchApprovalRequest): Promise<boolean>
  /** Ends a pending question as "no", for `runId` only when one is given. True when one was ended. */
  cancelApproval(runId?: string): boolean
  approvalPending(): boolean
  /** Head start for the on-screen cursor before each pointer step; 0 when nobody can see it. */
  pointerLeadMs(): number
}

// Why: a sidecar that is still starting has not given the helper the batch a stop is meant for.
const STOP_RETRY_MS = 50
const STOP_RETRIES = 40
// Why kept at all: a caller's stop travels on its own connection and can arrive before its batch does.
const EARLY_STOP_MS = 15_000
const MAX_EARLY_STOPS = 32
// Why: a stop that arrives after its batch ended must not be kept for the next batch under that id.
const MAX_FINISHED = 64

/**
 * Where a batch is. Only `submitted` is with the helper, so only then does a stop have to reach it;
 * in every earlier phase the mark alone keeps the batch from being sent.
 */
type BatchPhase = 'admitted' | 'asking' | 'queued' | 'submitted'

type BatchRun = {
  runId: string
  phase: BatchPhase
  stopped: boolean
  /** Resolves when the batch is stopped, so a wait on storage does not hold the batch. */
  whenStopped: Promise<undefined>
  stop(): void
  /** The id the helper knows the current submission by. Never the caller's, so a stop cannot reach another batch. */
  attempt: string | null
}

/** Sends one attempt of a batch on its way. `admit` must run last, right before the helper gets the batch; it throws when the batch was stopped. */
export type ComputerBatchSend = (
  batch: ComputerBatchRun,
  admit: () => void
) => Promise<ComputerBatchResult>

class StoppedBeforeStart extends Error {}

let oversight: ComputerBatchOversight | null = null
// The one record of every batch from the moment it is accepted until it ends.
const runs = new Map<string, BatchRun>()
const earlyStops = new Map<string, number>()
const finished = new Set<string>()
let lastBatch: Promise<unknown> = Promise.resolve()

export function setComputerBatchOversight(next: ComputerBatchOversight | null): void {
  oversight = next
}

function takeEarlyStop(runId: string): boolean {
  const until = earlyStops.get(runId)
  earlyStops.delete(runId)
  return until !== undefined && until >= Date.now()
}

/**
 * Stops a batch wherever it is: not here yet, queued, waiting for the user's answer, or in the helper.
 * No `runId` stops every batch. True only when a batch Orca holds was stopped.
 */
export async function stopComputerBatchRun(
  runId: string | undefined,
  stopInHelper: (attempt: string | undefined) => Promise<boolean>
): Promise<boolean> {
  const targets = [...runs.values()].filter((run) => runId === undefined || run.runId === runId)
  if (targets.length === 0) {
    if (runId === undefined) {
      // Nothing Orca admitted, but the helper may still be finishing something.
      return stopInHelper(undefined)
    }
    if (finished.has(runId)) {
      return false
    }
    earlyStops.set(runId, Date.now() + EARLY_STOP_MS)
    if (earlyStops.size > MAX_EARLY_STOPS) {
      earlyStops.delete(earlyStops.keys().next().value ?? runId)
    }
    return false
  }
  for (const run of targets) {
    run.stop()
  }
  const answeredNo = oversight?.cancelApproval(runId) ?? false
  // A batch that is not with the helper never gets there once it is marked.
  const heldBack = targets.some((run) => run.phase !== 'submitted')
  const sent = targets.flatMap((run) =>
    run.phase === 'submitted' && run.attempt ? [{ run, attempt: run.attempt }] : []
  )
  // Why checked each time: the batch may have ended, and its id may already belong to a new one.
  const stillSent = (): typeof sent =>
    sent.filter(
      ({ run, attempt }) =>
        runs.get(run.runId) === run && run.phase === 'submitted' && run.attempt === attempt
    )
  const stopSent = async (): Promise<boolean> => {
    const stops = await Promise.all(stillSent().map(({ attempt }) => stopInHelper(attempt)))
    return stops.some(Boolean)
  }
  let stopped = await stopSent()
  for (let tries = 0; !stopped && tries < STOP_RETRIES && stillSent().length > 0; tries++) {
    await new Promise((resolve) => setTimeout(resolve, STOP_RETRY_MS))
    stopped = await stopSent()
  }
  return stopped || answeredNo || heldBack
}

/** While Orca asks the user about an app, no agent action may run: one could press the answer. */
export function isComputerBatchApprovalPending(): boolean {
  return oversight?.approvalPending() ?? false
}

function notApproved(result: ComputerBatchResult, why: string): ComputerBatchResult {
  const name = result.approval?.name ?? 'this app'
  return {
    ...result,
    stateNote: `Nothing ran on ${name}: ${why} Do not retry until the user says they approved it.`
  }
}

function stoppedBeforeStart(runId: string): ComputerBatchResult {
  return {
    runId,
    results: [],
    stoppedAt: 0,
    interrupted: 'user_stop',
    stateNote: 'The batch was stopped before any step ran.',
    timings: { stepMs: [], settleMs: 0, observeMs: 0, settled: true, helperMs: 0, transportMs: 0 }
  }
}

/** Runs a batch with the user's approved apps, asking once per new app, and reports its progress. */
export function runOverseenComputerBatch(
  request: ComputerBatchRequest,
  send: ComputerBatchSend
): Promise<ComputerBatchResult> {
  const runId = request.runId ?? randomUUID()
  // Why refuse: stops, the overlay and the approval question find a batch by its id, so a second batch
  // under the same id would be stopped, or have its question answered, by the other caller.
  if (runs.has(runId)) {
    return Promise.reject(
      new RuntimeClientError(
        'invalid_argument',
        `A step batch with run id ${runId} has not finished; use a new run id or leave it out`
      )
    )
  }
  let markStopped = (): void => {}
  const run: BatchRun = {
    runId,
    phase: 'admitted',
    stopped: takeEarlyStop(runId),
    whenStopped: new Promise((resolve) => (markStopped = () => resolve(undefined))),
    stop: () => {
      run.stopped = true
      markStopped()
    },
    attempt: null
  }
  runs.set(runId, run)
  finished.delete(runId)
  // Why one at a time: the overlay, its Stop button and the approval question belong to a single batch.
  // Why raced: a batch stopped while it waits its turn answers at once, not when the one before it ends.
  const before = lastBatch
  const result = Promise.race([before, run.whenStopped]).then(() =>
    overseeComputerBatch({ ...request, runId }, run, send)
  )
  const settled = result.then(
    () => undefined,
    () => undefined
  )
  // The next batch still waits for both, so the one before this is never overtaken.
  lastBatch = Promise.all([before, settled])
  return result.finally(() => {
    runs.delete(runId)
    finished.add(runId)
    if (finished.size > MAX_FINISHED) {
      finished.delete(finished.values().next().value ?? runId)
    }
  })
}

async function overseeComputerBatch(
  request: ComputerBatchRequest & { runId: string },
  run: BatchRun,
  send: ComputerBatchSend
): Promise<ComputerBatchResult> {
  const { runId } = request
  if (run.stopped) {
    return stoppedBeforeStart(runId)
  }
  const watcher = oversight
  watcher?.begin({ runId, app: request.app, say: request.say, stepCount: request.steps.length })
  const stopListening = onComputerBatchStep((event) => {
    if (run.attempt !== null && event.runId === run.attempt) {
      watcher?.step({ ...event, runId })
    }
  })
  let result: ComputerBatchResult | null = null
  try {
    for (let asked = 0; ; asked++) {
      // No watcher means nobody could have approved anything.
      // Why raced: the list waits on storage, also on the save of an Allow, and Stop must not wait with it.
      const approvedApps = watcher
        ? await Promise.race([watcher.approvedApps(), run.whenStopped])
        : []
      if (run.stopped || !approvedApps) {
        return (result = stoppedBeforeStart(runId))
      }
      run.attempt = randomUUID()
      run.phase = 'queued'
      try {
        const reply = await send(
          {
            ...request,
            runId: run.attempt,
            approvedApps,
            events: watcher !== null,
            pointerLeadMs: watcher?.pointerLeadMs() ?? 0
          },
          // Why here: the batch may wait behind other computer calls and a starting sidecar, and until now the helper knows nothing of it.
          () => {
            if (run.stopped) {
              throw new StoppedBeforeStart()
            }
            run.phase = 'submitted'
          }
        )
        result = { ...reply, runId }
      } catch (error) {
        if (error instanceof StoppedBeforeStart) {
          return (result = stoppedBeforeStart(runId))
        }
        throw error
      } finally {
        run.phase = 'admitted'
        run.attempt = null
      }
      const app = result.approval
      // Steps already ran: the model must look at the state again, so the batch is not resumed.
      if (!app || result.results.length > 0) {
        return result
      }
      // A stop during the helper's approval check had no question to end; it must not open one.
      if (run.stopped) {
        return (result = stoppedBeforeStart(runId))
      }
      if (!watcher) {
        return notApproved(
          result,
          'the user has to approve the app in the Orca desktop app, and this host shows no window.'
        )
      }
      if (asked >= COMPUTER_BATCH_MAX_APPROVALS) {
        return notApproved(result, 'the user was asked and did not approve it.')
      }
      run.phase = 'asking'
      const allowed = await watcher.askApproval(runId, app)
      run.phase = 'admitted'
      if (!allowed) {
        return notApproved(result, 'the user did not approve it in Orca.')
      }
    }
  } finally {
    stopListening()
    watcher?.end(runId, result)
  }
}
