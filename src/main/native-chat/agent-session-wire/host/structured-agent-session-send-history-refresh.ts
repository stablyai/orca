import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import {
  refreshOpenStructuredAgentSessionAtRestHistory,
  type RefreshOpenAtRestHistoryContext
} from './structured-agent-session-at-rest-history-refresh'
import type { StructuredAgentSessionTaskQueue } from './structured-agent-session-task-queue'

const DEADLINE_MS = 3_000

type SendHistoryContext = Omit<RefreshOpenAtRestHistoryContext, 'isStarting' | 'signal'> & {
  deps: { store: Pick<AgentSessionRecordStore, 'readCommandReceipt'> }
  tasks: StructuredAgentSessionTaskQueue
  runtimeState: { startFlights: { has: (id: string) => boolean } }
  lifetime: { signal: AbortSignal }
}

/** An idle agent remembers only its own turns, so a send first retires one that missed outside turns. */
export class StructuredAgentSessionSendHistoryRefresh {
  private readonly flights = new Map<string, { sends: string[]; done: Promise<void> }>()

  constructor(private readonly context: () => SendHistoryContext) {}

  begin = (sessionId: string, operationId: string): void => {
    const flight = this.flights.get(sessionId)
    if (flight) {
      flight.sends.push(operationId)
      return
    }
    const { deps, sessions, tasks, lifetime } = this.context()
    const session = sessions.get(sessionId)
    const provider = deps.store.getConversation(sessionId)?.provider
    if (
      session?.child?.phase !== 'ready' ||
      !session.lastProviderTurnCommit ||
      !provider ||
      !deps.agents?.registration(provider)?.adapter.proveExternalHistoryAdvance
    ) {
      return
    }
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(DEADLINE_MS)])
    const sends = [operationId]
    const done = waitForPromiseWithSignal(this.refresh(sessionId, sends, signal), signal).catch(
      (error: unknown) => {
        deps.logger.warn('refreshing external provider history before a send failed', {
          scope: 'send-history-refresh',
          sessionId,
          error
        })
      }
    )
    this.flights.set(sessionId, { sends, done })
    // First reaction on `done`, so nothing arriving later can pass the operations waiting on it.
    void done.then(() => this.flights.delete(sessionId))
    void tasks.trackAttach(done)
  }

  /** Mutations wait here in arrival order; queueing on the lane would interrupt the retirement. */
  serialize = <T>(sessionId: string, task: () => Promise<T>): Promise<T> => {
    const run = () => this.context().tasks.serialize(sessionId, task)
    const flight = this.flights.get(sessionId)
    return flight ? flight.done.then(run) : run()
  }

  private async refresh(sessionId: string, sends: string[], signal: AbortSignal): Promise<void> {
    const context = this.context()
    for (const operationId of sends) {
      const receipt = await context.deps.store.readCommandReceipt({ kind: 'global' }, operationId)
      if (receipt.verdict === 'absent') {
        const isStarting = (id: string) => context.runtimeState.startFlights.has(id)
        return refreshOpenStructuredAgentSessionAtRestHistory(
          { ...context, isStarting, signal },
          sessionId
        )
      }
    }
  }
}
