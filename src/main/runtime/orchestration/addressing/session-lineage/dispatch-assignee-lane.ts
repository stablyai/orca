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
        `The task was not delivered: chat ${sessionId} stayed busy with another change, so nothing was recorded. Try again.`
      )
    }
    if ('wrote' in turn) {
      return turn.wrote
    }
    lane = turn.moved
  }
  return write()
}

/** Runs `run` when the lane reaches it, or null at the deadline; a refused turn never runs later. */
async function laneTurnBy<T>(
  host: { serialize: <R>(sessionId: string, task: () => Promise<R>) => Promise<R> },
  sessionId: string,
  deadline: number,
  run: () => T
): Promise<T | null> {
  // An object, since the lane's turn changes it after the race starts.
  const turnState: { at: 'waiting' | 'ran' | 'refused' } = { at: 'waiting' }
  const turn = host.serialize(sessionId, async () => {
    if (turnState.at === 'refused') {
      return null
    }
    turnState.at = 'ran'
    return run()
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'expired'>((resolve) => {
    timer = setTimeout(
      () => resolve('expired'),
      Math.min(MAX_TIMER_DELAY_MS, Math.max(0, deadline - Date.now()))
    )
  })
  try {
    const first = await Promise.race([turn, expired])
    if (first !== 'expired') {
      return first
    }
    if (turnState.at === 'ran') {
      return await turn
    }
    turnState.at = 'refused'
    return null
  } finally {
    clearTimeout(timer)
  }
}
