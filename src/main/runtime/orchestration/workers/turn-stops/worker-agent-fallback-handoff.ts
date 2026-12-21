import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import {
  decideWorkerAgentFallback,
  workerFallbackTrigger,
  type WorkerFallbackTrigger
} from '../../../../../shared/orchestration/workers/worker-agent-fallback'
import { parseRecordedWorkerLaunchOptions } from '../../../rpc/methods/orchestration/worker/start/launch/worker-launch-preferences'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { WORKER_SETTLED_STATES } from '../../terminal-authority/release/worker-terminal-ownership'
import type { WorkerTurnStop } from './worker-turn-stop-report'

/** A worker Orca moves on: the agents to try in order, and the usual report should none start. */
export type WorkerAgentFallbackMove = {
  dispatch: DispatchContextRow
  stop: WorkerTurnStop
  trigger: WorkerFallbackTrigger
  fromAgent: string | null
  /** Agents to try in order; each one that starts keeps the rest as its own list. */
  candidates: string[]
  /** Every agent the Task ran on before this move, the stopped worker's last. */
  ran: string[]
  report: () => boolean
}

const RecordedFallback = lazyZodSchema(() =>
  z.looseObject({
    terminal: z.string().nullish(),
    fallbackAgents: z.array(z.string()).nullish(),
    agentFallback: z.looseObject({ ran: z.array(z.string()) }).nullish()
  })
)

/** The move a stop calls for, or null when it stays with the usual report. */
export function planWorkerAgentFallback(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  stop: WorkerTurnStop
): Omit<WorkerAgentFallbackMove, 'report'> | null {
  const trigger = workerFallbackTrigger(stop)
  if (!trigger || (dispatch.status !== 'pending' && dispatch.status !== 'dispatched')) {
    return null
  }
  const worker = db.getWorkerDispatch(dispatch.id)
  if (
    !worker ||
    WORKER_SETTLED_STATES.includes(worker.state) ||
    db.isWorkerStopRequested(dispatch.id)
  ) {
    return null
  }
  const options = parseRecordedWorkerLaunchOptions(worker.start_options)
  const recorded = readRecordedFallback(worker.start_options)
  const decision = decideWorkerAgentFallback({
    agent: options.agent,
    fallbackAgents: recorded?.fallbackAgents ?? [],
    modelPinned: options.model !== undefined,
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
    ran: recorded?.agentFallback?.ran ?? (fromAgent ? [fromAgent] : [])
  }
}

function readRecordedFallback(raw: string): z.infer<typeof RecordedFallback> | undefined {
  try {
    const parsed = RecordedFallback.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

/** A usual report the move fell back to retries this often while its mail cannot be written. */
const REPORT_RETRY_MS = 30_000
const REPORT_RETRIES = 20

/** One move per Dispatch: while it runs, or its usual report still owes the coordinator, the same
 *  stop seen again stays quiet. */
export class WorkerAgentFallbackHandoffs {
  private readonly moving = new Set<string>()

  constructor(private readonly move: (move: WorkerAgentFallbackMove) => Promise<void>) {}

  handOff(
    db: OrchestrationDb,
    dispatch: DispatchContextRow,
    stop: WorkerTurnStop,
    report: () => boolean
  ): boolean {
    if (this.moving.has(dispatch.id)) {
      return workerFallbackTrigger(stop) !== null
    }
    const plan = planWorkerAgentFallback(db, dispatch, stop)
    if (!plan) {
      return false
    }
    this.moving.add(dispatch.id)
    let owed = false
    const settle = () => {
      if (!owed) {
        this.moving.delete(dispatch.id)
      }
    }
    const retry = (left: number) => {
      const timer = setTimeout(() => {
        if (report() || left <= 1) {
          owed = false
          settle()
        } else {
          retry(left - 1)
        }
      }, REPORT_RETRY_MS)
      timer.unref?.()
    }
    // After the report's transaction: the move stops this worker and starts another.
    setImmediate(() => {
      let reported = false
      const reportOnce = () => {
        reported = true
        const sent = report()
        // A report that could not be written stays owed until it is.
        if (!sent && !owed) {
          owed = true
          retry(REPORT_RETRIES)
        }
        settle()
        return sent
      }
      this.move({ ...plan, report: reportOnce })
        .catch((error: unknown) => {
          console.warn(
            '[orchestration] moving a worker to its fallback agent failed',
            dispatch.id,
            error
          )
          // The coordinator must still hear of the stop.
          if (!reported) {
            reportOnce()
          }
        })
        .finally(settle)
    })
    return true
  }
}

export type WorkerAgentFallbackHandOff = WorkerAgentFallbackHandoffs['handOff']

const runtimeHandoffs = new WeakMap<OrcaRuntimeService, WorkerAgentFallbackHandOff>()

/** This runtime's hand-off; the move, which starts workers, loads on first use. */
export function workerAgentFallbackHandOff(
  runtime: OrcaRuntimeService
): WorkerAgentFallbackHandOff {
  let handOff = runtimeHandoffs.get(runtime)
  if (!handOff) {
    const handoffs = new WorkerAgentFallbackHandoffs(async (move) => {
      const { moveWorkerToFallbackAgent } =
        await import('../../../rpc/methods/orchestration/worker/start/worker-agent-fallback-move')
      return moveWorkerToFallbackAgent(runtime, move)
    })
    handOff = handoffs.handOff.bind(handoffs)
    runtimeHandoffs.set(runtime, handOff)
  }
  return handOff
}
