import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  decideWorkerAgentFallback,
  readWorkerFallbackEntries,
  workerFallbackAfterEnd,
  workerFallbackTrigger,
  type WorkerFallbackEntry,
  type WorkerFallbackTrigger
} from '#shared/orchestration/workers/worker-agent-fallback'
import { parseRecordedWorkerLaunchOptions } from '../../../rpc/methods/orchestration/worker/start/launch/recorded-worker-launch-options'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, WorkerDispatchRow } from '../../db/orchestration-records'
import { WORKER_SETTLED_STATES } from '../../terminal-authority/release/worker-terminal-ownership'
import type { WorkerTurnStop } from './worker-turn-stop-report'

/** A worker Orca moves on: the agents to try in order, and the usual report should none start. */
export type WorkerAgentFallbackMove = {
  dispatch: DispatchContextRow
  stop: WorkerTurnStop
  trigger: WorkerFallbackTrigger
  fromAgent: string | null
  /** Entries to try in order; each one that starts keeps the rest as its own list. */
  candidates: WorkerFallbackEntry[]
  /** Every agent the Task ran on before this move, the stopped worker's last. */
  ran: string[]
  /** The worker already ended and its Dispatch failed, so there is nothing to stop. */
  ended: boolean
  /** Sends the usual stop report; one that cannot be written now is retried. */
  report: () => boolean
  /** Writes the move's own outcome mail, true once it exists; one that cannot be written now is retried. */
  deliver: (write: () => boolean) => boolean
}

const RecordedFallback = lazyZodSchema(() =>
  z.looseObject({
    terminal: z.string().nullish(),
    fallbackAgents: z.array(z.string()).nullish(),
    fallbackEntries: z.array(z.unknown()).nullish(),
    agentFallback: z.looseObject({ ran: z.array(z.string()) }).nullish()
  })
)

/** The move a stop calls for, or null when it stays with the usual report. */
export function planWorkerAgentFallback(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  stop: WorkerTurnStop
): Omit<WorkerAgentFallbackMove, 'report' | 'deliver'> | null {
  const trigger = workerFallbackTrigger(stop)
  if (!trigger) {
    return null
  }
  const ended = workerFallbackAfterEnd(stop)
  const worker = db.workerDispatches.getWorkerDispatch(dispatch.id)
  if (
    !worker ||
    db.workerStops.isWorkerStopRequested(dispatch.id) ||
    (ended ? !endedOnItsOwn(db, dispatch, stop) : !isRunning(dispatch, worker.state))
  ) {
    return null
  }
  const options = parseRecordedWorkerLaunchOptions(worker.start_options)
  const recorded = readRecordedFallback(worker.start_options)
  const decision = decideWorkerAgentFallback({
    agent: options.agent,
    model: options.model,
    fallbackAgents: readWorkerFallbackEntries(recorded?.fallbackAgents, recorded?.fallbackEntries),
    // A model a move carried over from its entry is Orca's, so that worker may move on again.
    modelPinned: options.model !== undefined && !recorded?.agentFallback,
    reusedTerminal: Boolean(recorded?.terminal?.trim()),
    trigger
  })
  if (!decision.switch) {
    return null
  }
  const fromAgent = options.agent ?? null
  return {
    dispatch,
    stop,
    trigger,
    fromAgent,
    candidates: [decision.next, ...decision.remaining],
    ran: recorded?.agentFallback?.ran ?? (fromAgent ? [fromAgent] : []),
    ended
  }
}

function isRunning(dispatch: DispatchContextRow, state: WorkerDispatchRow['state']): boolean {
  return (
    (dispatch.status === 'pending' || dispatch.status === 'dispatched') &&
    !WORKER_SETTLED_STATES.includes(state)
  )
}

/** Its end failed the Dispatch, which is still the Task's latest; a broken circuit never moves. */
function endedOnItsOwn(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  stop: WorkerTurnStop
): boolean {
  return (
    stop.settled === 'failed' &&
    db.dispatches.getDispatchContextById(dispatch.id)?.status === 'failed' &&
    db.dispatches.getDispatchContext(dispatch.task_id)?.id === dispatch.id
  )
}

function readRecordedFallback(raw: string): z.infer<typeof RecordedFallback> | undefined {
  try {
    const parsed = RecordedFallback.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** Mail the move owes retries this often while it cannot be written, then slower until it is. */
const REPORT_RETRY_MS = 30_000
const REPORT_RETRIES = 20
const REPORT_SLOW_RETRY_MS = 5 * 60_000

/** `released`: a reset removed the mailbox, so this move's mail is owed no more. */
type Handoff = { running: boolean; released?: true; retry?: ReturnType<typeof setTimeout> }

/** One move per Dispatch: while it runs, or its mail still owes the coordinator, the same stop seen
 *  again stays quiet. */
export class WorkerAgentFallbackHandoffs {
  private readonly handoffs = new Map<string, Handoff>()

  constructor(private readonly move: (move: WorkerAgentFallbackMove) => Promise<void>) {}

  handOff(
    db: OrchestrationDb,
    dispatch: DispatchContextRow,
    stop: WorkerTurnStop,
    report: () => boolean
  ): boolean {
    const id = dispatch.id
    if (this.handoffs.has(id)) {
      return workerFallbackTrigger(stop) !== null
    }
    const plan = planWorkerAgentFallback(db, dispatch, stop)
    if (!plan) {
      return false
    }
    const entry: Handoff = { running: true }
    this.handoffs.set(id, entry)
    const settle = () => {
      if (!entry.running && !entry.retry && this.handoffs.get(id) === entry) {
        this.handoffs.delete(id)
      }
    }
    const retry = (write: () => boolean, left: number) => {
      entry.retry = setTimeout(
        () => {
          entry.retry = undefined
          if (write()) {
            settle()
          } else {
            retry(write, left - 1)
          }
        },
        left > 0 ? REPORT_RETRY_MS : REPORT_SLOW_RETRY_MS
      )
      entry.retry.unref?.()
    }
    let delivered = false
    const deliver = (write: () => boolean) => {
      delivered = true
      if (entry.released) {
        return false
      }
      const sent = write()
      // Mail that could not be written stays owed until it is.
      if (!sent && !entry.retry) {
        retry(write, REPORT_RETRIES)
      }
      return sent
    }
    // After the report's transaction: the move stops this worker and starts another.
    setImmediate(() => {
      this.move({ ...plan, report: () => deliver(report), deliver })
        .catch((error: unknown) => {
          console.warn('[orchestration] moving a worker to its fallback agent failed', id, error)
          // The coordinator must still hear of the stop.
          if (!delivered) {
            deliver(report)
          }
        })
        .finally(() => {
          entry.running = false
          settle()
        })
    })
    return true
  }

  /** A reset removed the mailbox owed mail would land in: none is owed any more. */
  releaseOwedMail(): void {
    for (const [id, entry] of this.handoffs) {
      clearTimeout(entry.retry)
      entry.retry = undefined
      // A running move stays for the same stop seen again, but writes nothing.
      entry.released = true
      if (!entry.running) {
        this.handoffs.delete(id)
      }
    }
  }
}

export type WorkerAgentFallbackHandOff = WorkerAgentFallbackHandoffs['handOff']

const runtimeHandoffs = new WeakMap<
  object,
  { handoffs: WorkerAgentFallbackHandoffs; handOff: WorkerAgentFallbackHandOff }
>()

/** This runtime's hand-off; the move, which starts workers, loads on first use. */
export function workerAgentFallbackHandOff(
  runtime: OrcaRuntimeService
): WorkerAgentFallbackHandOff {
  let entry = runtimeHandoffs.get(runtime)
  if (!entry) {
    const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
      const { moveWorkerToFallbackAgent } =
        await import('../../../rpc/methods/orchestration/worker/start/worker-agent-fallback-move')
      return moveWorkerToFallbackAgent(runtime, move)
    })
    entry = { handoffs, handOff: handoffs.handOff.bind(handoffs) }
    runtimeHandoffs.set(runtime, entry)
  }
  return entry.handOff
}

/** Drops the mail this runtime's moves still owe, after a reset removed its mailbox. */
export function releaseWorkerAgentFallbackMail(runtime: object): void {
  runtimeHandoffs.get(runtime)?.handoffs.releaseOwedMail()
}
