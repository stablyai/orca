import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  refreshOpenStructuredAgentSessionAtRestHistory,
  type RefreshOpenAtRestHistoryContext
} from './structured-agent-session-at-rest-history-refresh'

const DEADLINE_MS = 3_000

type SendHistoryContext = Omit<RefreshOpenAtRestHistoryContext, 'isStarting' | 'signal'> & {
  runtimeState: { startFlights: { has: (id: string) => boolean } }
  lifetime: { signal: AbortSignal }
}

/** An idle agent remembers only its own turns, so a send first retires one that missed outside turns.
 *  Runs inside the send's own lane task, so whatever queues behind the send stays behind it. */
export async function refreshHistoryBeforeSend(
  context: SendHistoryContext,
  sessionId: string
): Promise<void> {
  const { deps, sessions, runtimeState, lifetime } = context
  const session = sessions.get(sessionId)
  const provider = deps.store.getConversation(sessionId)?.provider
  const adapter = provider && deps.agents?.registration(provider)?.adapter
  if (
    session?.child?.phase !== 'ready' ||
    !session.lastProviderTurnCommit ||
    !adapter ||
    !adapter.proveExternalHistoryAdvance ||
    // Retiring the agent would drop a wakeup it is about to start.
    adapter.awaitsSchedule?.(sessionId, Date.now())
  ) {
    return
  }
  const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(DEADLINE_MS)])
  let stopping: Promise<unknown> = Promise.resolve()
  const tasks: RefreshOpenAtRestHistoryContext['tasks'] = {
    // The lane is already held, so queueing on it would deadlock.
    retireIfIdle: async (_id, check, stop) => {
      if (signal.aborted || !(await check(signal)) || signal.aborted) {
        return false
      }
      const stopped = stop(() => !signal.aborted)
      stopping = stopped
      return stopped
    }
  }
  const isStarting = (id: string) => runtimeState.startFlights.has(id)
  try {
    await waitForPromiseWithSignal(
      refreshOpenStructuredAgentSessionAtRestHistory(
        { ...context, tasks, isStarting, signal },
        sessionId
      ),
      signal
    )
    return
  } catch (error) {
    deps.logger.warn('refreshing external provider history before a send failed', {
      scope: 'send-history-refresh',
      sessionId,
      error
    })
  }
  // The deadline abandons reads only: a send admitted during a stop would go to the closing agent.
  await stopping.catch(() => undefined)
}
