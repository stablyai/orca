import { watchProviderRelayInstance } from '../../../provider-relay/provider-relay-instance-signals'
import {
  keptRelayedRun,
  settleKeptAgentTurnIfEnded,
  stopKeptAgentTurn
} from './structured-agent-session-kept-agent-stop'
import type {
  StructuredAgentSessionCloseCause,
  StructuredAgentSessionLifetimeContext
} from './structured-agent-session-host-lifetime'

type OwedStopContext = Pick<
  StructuredAgentSessionLifetimeContext,
  'deps' | 'sessions' | 'runtimeState'
>
type Serialize = (sessionId: string, task: () => Promise<void>) => Promise<void>
type OwedStop = { run: string; byUser: boolean; reopened?: true; cancel: () => void }

const RETRY_FIRST_MS = 2_000
const RETRY_MAX_MS = 5 * 60_000

/** Closed chats whose agent may still run because its terminal host didn't answer the close. */
const owedStops = new Map<string, OwedStop>()

const keptRun = ({ deps }: OwedStopContext, sessionId: string) =>
  keptRelayedRun(deps.store.getRecord(sessionId))

/** Remembers, until Orca quits, to end the closed chat's agent; true when it already was. */
export function oweKeptAgentStop(
  context: OwedStopContext,
  serialize: Serialize,
  sessionId: string,
  cause: StructuredAgentSessionCloseCause
): boolean {
  const run = keptRun(context, sessionId)
  const before = owedStops.get(sessionId)
  if (!run) {
    return false
  }
  // A close after a reopen is a new one: it reports its own failure and retries soon.
  if (before?.run === run.id && !before.reopened) {
    before.byUser ||= cause === 'user-close'
    return true
  }
  before?.cancel()
  let delay = RETRY_FIRST_MS
  let timer: NodeJS.Timeout | undefined
  let trying = false
  const arm = (): void => {
    timer = setTimeout(attempt, delay)
    timer.unref()
    delay = Math.min(delay * 2, RETRY_MAX_MS)
  }
  const stopNow = async (): Promise<void> => {
    if (owedStops.get(sessionId) !== owed) {
      return
    }
    const { startFlights, acquireAborts } = context.runtimeState
    const session = context.sessions.get(sessionId)
    const reopened = !context.deps.store.isSessionExplicitlyClosed(sessionId)
    if (
      keptRun(context, sessionId)?.id !== run.id ||
      (reopened && !session) ||
      session?.child ||
      startFlights.has(sessionId) ||
      acquireAborts.has(sessionId)
    ) {
      // Deleted, started again or on a new run: this close no longer decides its agent.
      owed.cancel()
      return
    }
    if (reopened) {
      owed.reopened = true
      // Never ended from here, but the first close may still have reached its agent.
      if (await settleKeptAgentTurnIfEnded(context, sessionId)) {
        owed.cancel()
      }
      return
    }
    const stillShouldStop = (): boolean =>
      owedStops.get(sessionId) === owed &&
      keptRun(context, sessionId)?.id === run.id &&
      context.deps.store.isSessionExplicitlyClosed(sessionId)
    if (!(await stopKeptAgentTurn(context, sessionId, stillShouldStop))) {
      if (!context.deps.store.isSessionExplicitlyClosed(sessionId)) {
        owed.reopened = true
      } else {
        owed.cancel()
      }
      return
    }
    owed.cancel()
    if (owed.byUser) {
      context.deps.onUserClosedProvider?.({
        sessionId,
        fence: context.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 0
      })
    }
  }
  const attempt = (): void => {
    if (trying) {
      return
    }
    trying = true
    clearTimeout(timer)
    void serialize(sessionId, stopNow)
      .catch(() => {})
      .finally(() => {
        trying = false
        if (owedStops.get(sessionId) === owed) {
          arm()
        }
      })
  }
  const unwatch = watchProviderRelayInstance(run.instance, attempt)
  const owed: OwedStop = {
    run: run.id,
    byUser: cause === 'user-close',
    cancel: () => {
      clearTimeout(timer)
      unwatch()
      if (owedStops.get(sessionId) === owed) {
        owedStops.delete(sessionId)
      }
    }
  }
  owedStops.set(sessionId, owed)
  arm()
  return false
}

/** Its agent was ended by a later close. */
export function forgetOwedAgentStop(sessionId: string): void {
  owedStops.get(sessionId)?.cancel()
}
