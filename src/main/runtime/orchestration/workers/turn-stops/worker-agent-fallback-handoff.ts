import {
  decideWorkerAgentFallback,
  readWorkerFallbackEntries,
  workerFallbackAfterEnd,
  workerFallbackTrigger,
  type WorkerFallbackEntry,
  type WorkerFallbackTrigger
} from '#shared/orchestration/workers/worker-agent-fallback'
import { watchReplacedWorkerStops } from '../../../rpc/methods/orchestration/worker/stop/replaced-worker-stop-watch'
import { parseRecordedWorkerLaunchOptions } from '../../../rpc/methods/orchestration/worker/start/launch/recorded-worker-launch-options'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, WorkerDispatchRow } from '../../db/orchestration-records'
import { WORKER_SETTLED_STATES } from '../../terminal-authority/release/worker-terminal-ownership'
import { readRecordedFallback } from './recorded-worker-fallback'
import {
  fallbackOutcomeAfterRestart,
  writeWorkerFallbackResult
} from './worker-agent-fallback-result'
import type { WorkerStopPresence, WorkerTurnStop } from './worker-turn-stop-report'

/** A worker Orca moves on: the agents to try in order, and the usual report should none start. */
export type WorkerAgentFallbackMove = {
  dispatch: DispatchContextRow
  stop: WorkerTurnStop
  /** The worker's presence at the stop, when its report knows it: a newer one means it resumed since. */
  presence?: WorkerStopPresence
  trigger: WorkerFallbackTrigger
  fromAgent: string | null
  /** The worker this one itself replaced; a stop of that one ends the chain. */
  movedFrom?: string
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
  /** Whether a reset dropped this move's mail, so nothing of it may be saved as owed. */
  released?: () => boolean
}

/** The move a stop calls for, or null when it stays with the usual report. */
export function planWorkerAgentFallback(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  stop: WorkerTurnStop,
  presence?: WorkerStopPresence
): Omit<WorkerAgentFallbackMove, 'report' | 'deliver' | 'released'> | null {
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
    // Nobody named a model that a move carried over from its entry, or that came with a bot chat.
    modelPinned:
      options.model !== undefined && !options.modelFromBotChat && !recorded?.agentFallback,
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
    ...(presence ? { presence } : {}),
    ...(recorded?.agentFallback?.fromDispatchId
      ? { movedFrom: recorded.agentFallback.fromDispatchId }
      : {}),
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

/** Mail the move owes retries this often while it cannot be written, then slower until it is. */
const REPORT_RETRY_MS = 30_000
const REPORT_RETRIES = 20
const REPORT_SLOW_RETRY_MS = 5 * 60_000

type HandedStop = {
  db: OrchestrationDb
  dispatch: DispatchContextRow
  stop: WorkerTurnStop
  report: () => boolean
  stored: () => void
  presence?: WorkerStopPresence
}

type Handoff = {
  running: boolean
  first: Omit<HandedStop, 'dispatch'> & { dispatch: Pick<DispatchContextRow, 'id'> }
  /** What an earlier run's move came to is not read yet, so any stop seen meanwhile is kept. */
  undecided?: boolean
  /** A newer stop of the same worker, answered once this hand-off ends. */
  later?: HandedStop
  /** The move ended in the usual report, so the worker was not replaced. */
  reported?: true
  /** A reset removed the mailbox, so this move's mail is owed no more. */
  released?: true
  retry?: ReturnType<typeof setTimeout>
}

const sameStop = (a: Handoff['first'], b: HandedStop): boolean =>
  a.stop.reason === b.stop.reason &&
  a.stop.hungStretch === b.stop.hungStretch &&
  a.presence?.generation === b.presence?.generation

/** One move per Dispatch: while it runs, or its mail still owes the coordinator, the same stop seen
 *  again stays quiet. */
export class WorkerAgentFallbackHandoffs {
  private readonly handoffs = new Map<string, Handoff>()

  constructor(
    private readonly move: (move: WorkerAgentFallbackMove) => Promise<void>,
    /** Watches for someone stopping the worker from its hand-off on, until the returned call. */
    private readonly watchStops: (dispatchId: string, movedFrom?: string) => () => void = () =>
      () => {}
  ) {}

  handOff(
    db: OrchestrationDb,
    dispatch: DispatchContextRow,
    stop: WorkerTurnStop,
    report: () => boolean,
    stored: () => void = () => {},
    presence?: WorkerStopPresence
  ): boolean {
    const id = dispatch.id
    const handed: HandedStop = {
      db,
      dispatch,
      stop,
      report,
      stored,
      ...(presence ? { presence } : {})
    }
    const open = this.handoffs.get(id)
    if (open) {
      if (workerFallbackTrigger(stop) === null) {
        return false
      }
      if (open.undecided || !sameStop(open.first, handed)) {
        open.later = handed
      }
      return true
    }
    const plan = planWorkerAgentFallback(db, dispatch, stop, presence)
    if (!plan) {
      return false
    }
    const entry: Handoff = { running: true, first: handed }
    const unwatch = this.watchStops(id, plan.movedFrom)
    this.handoffs.set(id, entry)
    const deliver = this.delivery(entry)
    let delivered = false
    const deliverOnce = (write: () => boolean) => {
      delivered = true
      return deliver(write)
    }
    const reportStop = () => {
      entry.reported = true
      return deliverOnce(report)
    }
    // After the report's transaction: the move stops this worker and starts another.
    setImmediate(() => {
      this.move({
        ...plan,
        report: reportStop,
        deliver: deliverOnce,
        released: () => entry.released === true
      })
        .catch((error: unknown) => {
          console.warn('[orchestration] moving a worker to its fallback agent failed', id, error)
          // The coordinator must still hear of the stop.
          if (!delivered) {
            reportStop()
          }
        })
        .finally(() => {
          unwatch()
          entry.running = false
          this.settle(entry)
        })
    })
    return true
  }

  /** Writes the hand-off's mail, retrying one that cannot be written now until it is. */
  private delivery(entry: Handoff): (write: () => boolean) => boolean {
    const { id } = entry.first.dispatch
    // The stop stays pending on disk until mail of the move is written, so a restart still owes it.
    const written = (write: () => boolean) => {
      try {
        const sent = write()
        if (sent) {
          entry.first.stored()
          entry.first.db.fallbackResults.clear(id)
        }
        return sent
      } catch (error) {
        // An uncaught error in the retry timer would end the host.
        console.warn('[orchestration] could not write a worker fallback report', id, error)
        return false
      }
    }
    const retry = (write: () => boolean, left: number) => {
      entry.retry = setTimeout(
        () => {
          entry.retry = undefined
          if (written(write)) {
            this.settle(entry)
          } else {
            retry(write, left - 1)
          }
        },
        left > 0 ? REPORT_RETRY_MS : REPORT_SLOW_RETRY_MS
      )
      entry.retry.unref?.()
    }
    return (write) => {
      if (entry.released) {
        return false
      }
      const sent = written(write)
      // Mail that could not be written stays owed until it is.
      if (!sent && !entry.retry) {
        retry(write, REPORT_RETRIES)
      }
      return sent
    }
  }

  private settle(entry: Handoff): void {
    const { id } = entry.first.dispatch
    if (entry.running || entry.retry || this.handoffs.get(id) !== entry) {
      return
    }
    this.handoffs.delete(id)
    const { later } = entry
    if (!later) {
      return
    }
    try {
      this.answerLater(entry, later)
    } catch (error) {
      // Its rows could not be read, and an uncaught error in a timer would end the host.
      console.warn('[orchestration] could not answer a newer worker stop yet', id, error)
      this.handoffs.set(id, entry)
      entry.retry = setTimeout(() => {
        entry.retry = undefined
        this.settle(entry)
      }, REPORT_RETRY_MS)
      entry.retry.unref?.()
    }
  }

  private answerLater(entry: Handoff, later: HandedStop): void {
    const { id } = entry.first.dispatch
    // A move that told its own outcome covers the later stop; the usual report of the first does not.
    const answer = entry.reported ? later.report : () => true
    const { db, stop, report, stored, presence } = later
    const dispatch = db.dispatches.getDispatchContextById(id) ?? later.dispatch
    if (entry.reported && this.handOff(db, dispatch, stop, report, stored, presence)) {
      return
    }
    const owed: Handoff = {
      running: false,
      first: later,
      ...(entry.reported ? { reported: true } : {})
    }
    this.handoffs.set(id, owed)
    this.delivery(owed)(answer)
    this.settle(owed)
  }

  /** Sends what moves of an earlier run still owe their creators. Runs before this start's pass over
   *  stopped workers, so that pass reports no stop a result covers. */
  sendOwedResults(db: OrchestrationDb, notify: (handle: string, type: string) => void): void {
    for (const { dispatchId, result } of db.fallbackResults.list()) {
      if (this.handoffs.has(dispatchId)) {
        continue
      }
      const stop: WorkerTurnStop = { from: result.from, reason: 'exited', lastOutput: undefined }
      const owed: Handoff = {
        running: false,
        undecided: true,
        first: { db, dispatch: { id: dispatchId }, stop, report: () => false, stored: () => {} }
      }
      const decide = (): (() => boolean) => {
        const dispatch = db.dispatches.getDispatchContextById(dispatchId)
        const outcome = dispatch && fallbackOutcomeAfterRestart(db, dispatch, result)
        owed.undecided = false
        if (!dispatch || !outcome) {
          // Nothing is owed, so a stop kept meanwhile gets its usual report.
          owed.reported = true
          return () => true
        }
        return () => writeWorkerFallbackResult(db, dispatch, { ...result, outcome }, notify)
      }
      this.handoffs.set(dispatchId, owed)
      let mail: (() => boolean) | undefined
      // Rows that cannot be read now are read again, so no stop this result covers is reported meanwhile.
      this.delivery(owed)(() => (mail ??= decide())())
      this.settle(owed)
    }
  }

  /** A reset removed the mailbox owed mail would land in: none is owed any more. */
  releaseOwedMail(): void {
    for (const [id, entry] of this.handoffs) {
      clearTimeout(entry.retry)
      entry.retry = undefined
      // A running move stays for the same stop seen again, but writes nothing.
      entry.released = true
      // A stop seen only after the reset is still answered.
      const waiting = entry.later
      entry.later = undefined
      try {
        // Nor does a restart owe it: the stop is settled unless the worker has a newer one.
        entry.first.stored()
        waiting?.stored()
      } catch (error) {
        console.warn('[orchestration] could not settle a worker stop after a reset', id, error)
      }
      if (!entry.running) {
        this.handoffs.delete(id)
      }
    }
  }
}

type WorkerAgentFallbackHandOff = WorkerAgentFallbackHandoffs['handOff']

const runtimeHandoffs = new WeakMap<
  object,
  { handoffs: WorkerAgentFallbackHandoffs; handOff: WorkerAgentFallbackHandOff }
>()

/** This runtime's hand-offs; the move, which starts workers, loads on first use. */
function runtimeHandoffsOf(runtime: OrcaRuntimeService) {
  let entry = runtimeHandoffs.get(runtime)
  if (!entry) {
    const handoffs = new WorkerAgentFallbackHandoffs(
      async (move) => {
        const { moveWorkerToFallbackAgent } =
          await import('../../../rpc/methods/orchestration/worker/start/worker-agent-fallback-move')
        return moveWorkerToFallbackAgent(runtime, move)
      },
      (dispatchId, movedFrom) => watchReplacedWorkerStops(runtime, dispatchId, movedFrom).done
    )
    entry = { handoffs, handOff: handoffs.handOff.bind(handoffs) }
    runtimeHandoffs.set(runtime, entry)
  }
  return entry
}

export function workerAgentFallbackHandOff(
  runtime: OrcaRuntimeService
): WorkerAgentFallbackHandOff {
  return runtimeHandoffsOf(runtime).handOff
}

/** Sends the results an earlier run's moves still owe; see `sendOwedResults`. */
export function sendOwedWorkerFallbackResults(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  notify: (handle: string, type: string) => void
): void {
  try {
    runtimeHandoffsOf(runtime).handoffs.sendOwedResults(db, notify)
  } catch (error) {
    // The pass over stopped workers still runs; the rows wait for the next start.
    console.warn('[orchestration] could not read owed fallback results', error)
  }
}

/** Drops the mail this runtime's moves still owe, after a reset removed its mailbox. */
export function releaseWorkerAgentFallbackMail(runtime: object): void {
  runtimeHandoffs.get(runtime)?.handoffs.releaseOwedMail()
}
