import type { OrchestrationDb } from '../db/orchestration-db'
import { CrewChanges } from './crew-changes'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { watchWorkerDockBackfillHost } from '../dock/worker-dock-delegation-wake'
import { workerDockSourceSessions } from '../dock/worker-dock-source'

/** Follows the bound orchestration database: its changes reach crew readers and worker docks. */
export class CrewDatabaseWatch {
  /** The database's own changes (Runs, Dispatches, mail), without terminal identity's. */
  readonly changes = new CrewChanges()
  private unwatchDb: (() => void) | undefined

  constructor(private readonly crewChanges: Pick<CrewChanges, 'notify'>) {}

  bind(db: OrchestrationDb): void {
    this.unwatchDb?.()
    let closed = false
    let queued = false
    const publishSources = () => {
      if (closed || queued || !db.workerDockSources.hasChanges) {
        return
      }
      queued = true
      queueMicrotask(() => {
        queued = false
        if (closed) {
          return
        }
        try {
          if (db.db.isTransaction) {
            return
          }
          const host = getStructuredAgentSessionHost()
          for (const source of db.workerDockSources.changedSources()) {
            if (closed) {
              return
            }
            let sessions: string[]
            try {
              // A cleared chat shows a later session of the source's lineage.
              sessions = workerDockSourceSessions(source)
            } catch (error) {
              console.warn('[orchestration] resolving worker dock source sessions failed', error)
              sessions = [source]
            }
            for (const sessionId of sessions) {
              if (closed) {
                return
              }
              try {
                host?.publishBackgroundTasks(sessionId)
              } catch (error) {
                console.warn('[orchestration] publishing background tasks failed', error)
              }
            }
          }
        } catch (error) {
          console.warn('[orchestration] publishing worker dock sources failed', error)
        }
      })
    }
    const unwatchSources = db.workerDockSources.watch(publishSources)
    // Earlier bot handoffs are backfilled once the chats' lineage is loaded, then their islands look again.
    const unwatchBackfill = watchWorkerDockBackfillHost(db)
    const unwatchDb = db.crewChanges.subscribe((facets) => {
      if (closed) {
        return
      }
      publishSources()
      // A paired worker's dock-only notice has no crew or approval changes.
      if (facets.size === 0 && facets.sessionIds) {
        return
      }
      this.changes.notify(facets)
      this.crewChanges.notify(facets)
    })
    const teardown = (notify: boolean) => {
      if (closed) {
        return
      }
      closed = true
      unwatchClose()
      unwatchSources()
      unwatchDb()
      unwatchBackfill()
      if (notify) {
        // Invalidate any retained CrewReadModel host so it cannot query a closed SQLite handle.
        this.changes.notify()
        this.crewChanges.notify()
      }
    }
    const unwatchClose = db.onClose(() => teardown(true))
    this.unwatchDb = () => teardown(false)
    this.changes.notify()
    this.crewChanges.notify()
    publishSources()
  }
}
