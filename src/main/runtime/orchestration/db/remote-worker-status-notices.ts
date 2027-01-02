import type { OrchestrationConnection } from './orchestration-connection'
import { orchestrationReader } from './reader-worker/orchestration-reader-client'
import { scopedCrewChange } from '../crew/crew-changes'
import { workerDockSourceOfSession, workerDockSourceSessions } from '../dock/worker-dock-source'

export function createRemoteWorkerStatusNotices(db: OrchestrationConnection) {
  // 0 wakes the session, 1 refreshes details, 2 can change membership.
  const pending = new Map<string, number>()
  const checks = new Map<string, string[]>()
  let queued = false
  let reading = false

  // Only opening a closed dock needs a committed snapshot. Never hold up live notices for it.
  const checkMembership = async () => {
    reading = true
    const batch = Array.from(checks, ([source, sessions]) => ({
      source,
      sessions,
      version: db.workerDockSources.version(source)
    }))
    const active = new Set<string>()
    try {
      const remoteDockSessions = [...new Set(batch.flatMap((item) => item.sessions))]
      const rows = await orchestrationReader().read(db, 'dispatchesCreatedByAny', {
        creators: { remoteDockSessions },
        recentLimit: 1
      })
      for (const row of rows) {
        if (row.creatorOrcaSessionId) {
          active.add(row.creatorOrcaSessionId)
        }
      }
    } catch (error) {
      if (!db.isClosed) {
        console.warn('[orchestration] remote dock membership unavailable', error)
      }
    }
    reading = false
    for (const { source, sessions, version } of batch) {
      if (db.isClosed || db.db.isTransaction) {
        return
      }
      if (checks.get(source) !== sessions) {
        continue
      }
      // Progress during the read can revive an expired worker. Retry only a negative result.
      const found = sessions.some((id) => active.has(id))
      if (!found && db.workerDockSources.version(source) !== version) {
        continue
      }
      checks.delete(source)
      if (found && !db.workerDockSources.read(source)?.open) {
        try {
          db.workerDockSources.invalidate(source)
        } catch (error) {
          console.warn('[orchestration] remote dock notice failed', error)
        }
      }
    }
    schedule()
  }

  const flush = () => {
    queued = false
    // Leave new writes from listeners for the next flush.
    const sessions = [...pending.keys()]
    for (const sessionId of sessions) {
      if (db.isClosed || db.db.isTransaction) {
        return
      }
      const dock = pending.get(sessionId)
      pending.delete(sessionId)
      if (dock) {
        try {
          const source = workerDockSourceOfSession(sessionId)
          if (db.workerDockSources.read(source)?.open) {
            checks.delete(source)
          } else if (dock === 2 || !checks.has(source)) {
            checks.set(source, workerDockSourceSessions(source))
          }
          db.workerDockSources.invalidate(source, false)
          db.crewChanges.notify(scopedCrewChange([], { sessionIds: new Set([source]) }))
        } catch (error) {
          console.warn('[orchestration] remote dock notice failed', error)
        }
      }
      try {
        db.sessionWorkersListener?.(sessionId)
      } catch (error) {
        console.warn('[orchestration] remote worker notice failed', error)
      }
    }
    if (!reading && checks.size && !db.isClosed && !db.db.isTransaction) {
      void checkMembership()
    }
  }

  const schedule = () => {
    if (!queued && (pending.size || (!reading && checks.size))) {
      queued = true
      queueMicrotask(flush)
    }
  }
  return {
    schedule,
    changed: (sessionId: string, dock: 0 | 1 | 2) => {
      pending.set(sessionId, Math.max(pending.get(sessionId) ?? 0, dock))
      schedule()
    }
  }
}
