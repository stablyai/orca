import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { AgentSessionJournalError } from '../../agent-session-journal/writing/journal-write-guards'
import type { StatusFeedSession } from './structured-agent-session-status-feed-deps'
import type { StructuredAgentSessionJournalProjection } from './structured-agent-session-status-journal-projection'

export type StatusProjectionObserver = (
  projection: StructuredAgentSessionJournalProjection,
  sessionId: string
) => void

type PendingStatusPublish = {
  readonly journal: AgentSessionJournal | SqlAgentSessionJournal
  dirty: boolean
  replay: boolean
  observers: Set<StatusProjectionObserver>
  running: Promise<void>
}

export type StatusPublishQueueDeps = {
  getSession: (sessionId: string) => StatusFeedSession | undefined
  readProjection: (
    sessionId: string,
    journal: AgentSessionJournal | SqlAgentSessionJournal,
    observed: (projection: StructuredAgentSessionJournalProjection) => void,
    invalidated: () => void
  ) => Promise<StructuredAgentSessionJournalProjection | null>
  publishProjection: (
    sessionId: string,
    session: StatusFeedSession,
    projection: StructuredAgentSessionJournalProjection,
    options?: { replay?: boolean }
  ) => void
  logFailure: (scope: string, message: string, sessionId: string, error: unknown) => void
}

/** Coalesces rapid status publishes per session into a single serial read-and-publish loop. */
export class StructuredAgentSessionStatusPublishQueue {
  private readonly pending = new Map<string, PendingStatusPublish>()

  constructor(private readonly deps: StatusPublishQueueDeps) {}

  cancel(sessionId: string): void {
    const state = this.pending.get(sessionId)
    if (state) {
      state.dirty = false
      state.observers.clear()
      this.pending.delete(sessionId)
    }
  }

  publish(
    sessionId: string,
    journal?: AgentSessionJournal | SqlAgentSessionJournal,
    options?: { replay?: boolean },
    observed?: StatusProjectionObserver
  ): void | Promise<void> {
    const session = this.deps.getSession(sessionId)
    if (!session || (journal && journal !== session.journal && journal.isClosed)) {
      return
    }
    const existing = this.pending.get(sessionId)
    if (existing) {
      if (existing.journal === session.journal) {
        existing.dirty = true
        existing.replay = existing.replay && options?.replay === true
        if (observed) {
          existing.observers.add(observed)
        }
        return existing.running
      }
      existing.dirty = false
      existing.observers.clear()
      this.pending.delete(sessionId)
    }
    const state: PendingStatusPublish = {
      journal: session.journal,
      dirty: true,
      replay: options?.replay === true,
      observers: new Set(observed ? [observed] : []),
      running: Promise.resolve()
    }
    const run = async (): Promise<void> => {
      try {
        while (state.dirty) {
          const currentSession = this.deps.getSession(sessionId)
          if (!currentSession || currentSession.journal !== state.journal) {
            return
          }
          state.dirty = false
          const replay = state.replay
          state.replay = true
          const observers = state.observers
          state.observers = new Set()
          const source = state.journal
          let invalidated = false
          try {
            await this.deps.readProjection(
              sessionId,
              source,
              (projection) => {
                const live = this.deps.getSession(sessionId)
                if (live?.journal === source) {
                  // A reopened journal can show a plan before its first live commit.
                  if (!live.lastPlanWrite && projection.work?.planWrite) {
                    live.lastPlanWrite = projection.work.planWrite
                  }
                  // The selected tool can hide a concurrent plan write, including its settlement.
                  const plan = live.lastPlanWrite
                  const value =
                    plan &&
                    plan.epoch === projection.epoch &&
                    plan.revision !== projection.work?.planWrite?.revision &&
                    plan.turnItemId === projection.work?.activeTurn?.item.itemId
                      ? { ...projection, work: { ...projection.work, planWrite: plan } }
                      : projection
                  this.deps.publishProjection(
                    sessionId,
                    live,
                    value,
                    replay ? { replay: true } : undefined
                  )
                  for (const observer of observers) {
                    try {
                      observer(value, sessionId)
                    } catch (error) {
                      this.deps.logFailure(
                        'status-projection-observer',
                        'observing chat status failed',
                        sessionId,
                        error
                      )
                    }
                  }
                }
              },
              () => {
                invalidated = true
              }
            )
          } catch (error: unknown) {
            if (
              source.isClosed &&
              error instanceof AgentSessionJournalError &&
              error.code === 'journal_closed' &&
              this.deps.getSession(sessionId)?.journal !== source
            ) {
              return
            }
            this.deps.logFailure('status-read', 'reading chat status failed', sessionId, error)
          }
          if (invalidated && this.pending.get(sessionId) === state) {
            const live = this.deps.getSession(sessionId)
            if (live?.journal === state.journal && !live.journal.isClosed) {
              state.dirty = true
              state.replay = state.replay && replay
              for (const observer of observers) {
                state.observers.add(observer)
              }
            }
          }
        }
      } finally {
        if (this.pending.get(sessionId) === state) {
          this.pending.delete(sessionId)
        }
      }
    }
    this.pending.set(sessionId, state)
    state.running = run()
    return state.running
  }
}
