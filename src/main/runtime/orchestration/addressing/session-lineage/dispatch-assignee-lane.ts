import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { MAX_TIMER_DELAY_MS } from '../../../../../shared/concurrency/timer-delay'
import { OrchestrationError } from '../../orchestration-error'
import { dispatchAssigneeOrcaSessionId } from './dispatch-assignee-orca-session-id'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from './structured-session-lineage'

type LaneTurn<T> = { wrote: T } | { moved: string }

/** Writes a Dispatch's custody of a chat this host runs inside that chat's session lane, so a
 *  guarded change admitted in the lane either commits first or sees the Dispatch. `write` is
 *  synchronous: once the lane reaches it, it finishes before the deadline can refuse it. */
export async function writeInDispatchAssigneeLane<T>(
  assignee: { handle: string; processIncarnation: string | null | undefined },
  deadline: number,
  write: () => T
): Promise<T> {
  const sessionId = dispatchAssigneeOrcaSessionId(assignee)
  const host = sessionId ? getStructuredAgentSessionHost() : null
  if (!sessionId || !host) {
    return write()
  }
  const store = conversationRecordReader(host.deps.store)
  const runningHere = (): string | null => {
    const running = resolveLineageRunningSession(store, sessionId)
    return running.kind === 'here' ? running.sessionId : null
  }
  let lane = runningHere()
  while (lane) {
    const held: string = lane
    const turn = await laneTurnBy(host, held, deadline, (): LaneTurn<T> => {
      // A /clear during the wait moves the conversation to a successor with its own lane.
      const now = runningHere()
      return now && now !== held ? { moved: now } : { wrote: write() }
    })
    if (turn === null) {
      throw new OrchestrationError(
        'dispatch_preamble_undelivered',
        `Chat ${sessionId} stayed busy with another change, so Orca did not make it this task's worker. Try again.`
      )
    }
    if ('wrote' in turn) {
      return turn.wrote
    }
    lane = turn.moved
  }
  return write()
}

type LaneHost = { serialize: <R>(sessionId: string, task: () => Promise<R>) => Promise<R> }
/** Dropped at its deadline, which releases its write while the lane stays held. */
type LaneWaiter = { enter: (() => void) | null }

/** Per host and chat, the custody writes waiting on the one lane turn queued for them all, so
 *  attempts that expire behind a held lane leave nothing queued. */
const waitingByHost = new WeakMap<LaneHost, Map<string, LaneWaiter[]>>()

/** Runs `run` when the lane reaches it, or null at the deadline; a refused attempt never runs later. */
function laneTurnBy<T>(
  host: LaneHost,
  sessionId: string,
  deadline: number,
  run: () => T
): Promise<T | null> {
  let lanes = waitingByHost.get(host)
  if (!lanes) {
    lanes = new Map()
    waitingByHost.set(host, lanes)
  }
  let waiting = lanes.get(sessionId)
  if (!waiting) {
    const queued: LaneWaiter[] = []
    waiting = queued
    lanes.set(sessionId, queued)
    const turns = lanes
    void host.serialize(sessionId, async () => {
      turns.delete(sessionId)
      for (const waiter of queued) {
        waiter.enter?.()
      }
    })
  }
  const queued = waiting
  return new Promise<T | null>((resolve, reject) => {
    const waiter: LaneWaiter = {
      enter: () => {
        waiter.enter = null
        clearTimeout(timer)
        try {
          resolve(run())
        } catch (error) {
          reject(error)
        }
      }
    }
    queued.push(waiter)
    const timer = setTimeout(
      () => {
        if (waiter.enter) {
          waiter.enter = null
          queued.splice(queued.indexOf(waiter), 1)
          resolve(null)
        }
      },
      Math.min(MAX_TIMER_DELAY_MS, Math.max(0, deadline - Date.now()))
    )
  })
}
