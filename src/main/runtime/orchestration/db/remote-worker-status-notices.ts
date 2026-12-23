import type { OrchestrationDb } from './orchestration-db'
import { scopedCrewChange } from '../crew/crew-changes'
import { workerDockSourceOfSession, workerDockSourceSessions } from '../dock/worker-dock-source'
import { REMOTE_WORKER_DOCK_ROWS_SQL } from './remote-owned/remote-worker-dock-candidate'

export function createRemoteWorkerStatusNotices(db: OrchestrationDb) {
  const pending = new Map<string, number>()
  let queued = false
  const schedule = () => {
    if (queued || pending.size === 0) {
      return
    }
    queued = true
    queueMicrotask(() => {
      queued = false
      if (db.isClosed) {
        pending.clear()
        return
      }
      if (db.db.isTransaction) {
        return
      }
      const changed = [...pending]
      pending.clear()
      for (const [index, [sessionId, dock]] of changed.entries()) {
        if (db.isClosed) {
          pending.clear()
          return
        }
        if (db.db.isTransaction) {
          for (const [id, change] of changed.slice(index)) {
            pending.set(id, Math.max(pending.get(id) ?? 0, change))
          }
          return
        }
        try {
          if (dock) {
            const source = workerDockSourceOfSession(sessionId)
            const hasRows =
              (dock === 2 || db.workerDockSources.read(source)?.open === false) &&
              Boolean(
                db.db
                  .prepare(`SELECT 1 ${REMOTE_WORKER_DOCK_ROWS_SQL} LIMIT 1`)
                  .get(JSON.stringify(workerDockSourceSessions(source)))
              )
            db.workerDockSources.invalidate(source, hasRows)
            db.crewChanges.notify(scopedCrewChange([], { sessionIds: new Set([source]) }))
          }
          db.sessionWorkersListener?.(sessionId)
        } catch (error) {
          console.warn('[orchestration] remote worker notice failed', error)
        }
      }
    })
  }
  return {
    schedule,
    changed: (sessionId: string, dock: 0 | 1 | 2) => {
      pending.set(sessionId, Math.max(pending.get(sessionId) ?? 0, dock))
      schedule()
    }
  }
}
