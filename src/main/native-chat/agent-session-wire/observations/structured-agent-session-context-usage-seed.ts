import { MAX_RETAINED_SESSIONS } from '../publication/subscribers/structured-agent-session-activity-retention'
import type { AgentSessionContextUsageDelivery } from '../publication/subscribers/agent-session-context-usage-delivery'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

/** Seeds in-memory persisted context usage for restored chats off the main thread via the journal
 *  reader pool, guarded by each session's persisted revision so newer commits or clears win. */
export function createPersistedContextUsageSeeder(input: {
  deps: Pick<StructuredAgentSessionHostDeps, 'journalDatabase' | 'store' | 'logger'>
  contextUsage: Pick<AgentSessionContextUsageDelivery, 'persistedRevision' | 'rememberPersisted'>
}) {
  let pending: Promise<void> = Promise.resolve()

  const seed = (sessionIds?: readonly string[]): Promise<void> => {
    const database = input.deps.journalDatabase
    if (!database || database.isClosed || typeof database.readers?.database !== 'function') {
      return pending
    }
    const raw = sessionIds ?? [
      ...new Set([
        ...(input.deps.store.listVisibleSessionIds?.() ?? []),
        ...(input.deps.store.listConversations?.().map((row) => row.sessionId) ?? [])
      ])
    ]
    const targets = raw.slice(0, MAX_RETAINED_SESSIONS)
    if (targets.length === 0) {
      return pending
    }
    const revisions = new Map(targets.map((id) => [id, input.contextUsage.persistedRevision(id)]))
    const run = database.readers
      .database({ kind: 'context-usage-chats', sessionIds: targets })
      .then((result) => {
        if (result.kind !== 'context-usage-chats') {
          return
        }
        for (const [sessionId, usage] of result.usages) {
          input.contextUsage.rememberPersisted(sessionId, usage, revisions.get(sessionId))
        }
      })
      .catch((error: unknown) => {
        if (!database.isClosed) {
          input.deps.logger.warn('seeding restored chat context usage failed', {
            scope: 'context-usage-seed',
            error
          })
        }
      })
    pending = pending.then(
      () => run,
      () => run
    )
    return run
  }

  return {
    seed,
    whenReady: (): Promise<void> => pending
  }
}
