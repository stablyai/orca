import type { WorkerDockSnapshot } from '../../../../shared/orchestration/dock/worker-dock'
import { sessionCrewChanges } from '../crew/crew-changes'
import type { WorkerDockElsewhereActivitySource } from './worker-dock-elsewhere-activity'
import type { WorkerDockElsewhereRead } from './worker-dock-elsewhere'

export type WorkerDockActivityWatch = {
  refresh: () => number | null
  subscribe: (wake: () => void) => () => void
}

/** Whether a snapshot shows, or keeps watching for, Other chats rows. */
export function watchesElsewhere(snapshot: WorkerDockSnapshot): boolean {
  return Boolean(
    snapshot.elsewhere?.length || snapshot.relations || snapshot.hasUnverifiedElsewhere
  )
}

/** Manages a worker dock stream's own-worker and Other-chats activity subscriptions. */
export function createWorkerDockStreamWatch(options: {
  activity?: WorkerDockActivityWatch
  elsewhereActivity?: WorkerDockElsewhereActivitySource
  onActivity: () => void
  onElsewhere: () => void
  currentElsewhere: () => WorkerDockElsewhereRead | undefined
}): { sync: (snapshot: WorkerDockSnapshot) => void; close: () => void } {
  let closed = false
  let unwatchActivity: (() => void) | undefined
  let unwatchElsewhere: (() => void) | undefined

  return {
    sync(snapshot) {
      if (closed) {
        return
      }
      const live =
        snapshot.hasUnverifiedWorkers ||
        snapshot.identities.some(
          // An unsettled stopped row is an exited worker whose chat can be continued.
          (row) =>
            !['failed', 'unexpected', 'saving'].includes(row.state) ||
            (row.state === 'unexpected' && !row.settlement)
        )
      if (live && !unwatchActivity) {
        unwatchActivity = options.activity?.subscribe(options.onActivity)
      } else if (!live && unwatchActivity) {
        unwatchActivity()
        unwatchActivity = undefined
      }
      // Other chats' counted workers (aged-out ones too, so a recovery shows) and their chats' names.
      const watching = watchesElsewhere(snapshot)
      if (watching && !unwatchElsewhere) {
        const panes = options.elsewhereActivity?.subscribe(options.onElsewhere)
        const records = sessionCrewChanges.subscribe((facets) => {
          const elsewhere = options.currentElsewhere()
          // A store or host change names no record: the rows' names may all have changed.
          if (
            elsewhere?.elsewhere.length &&
            (!facets.recordIds || facets.recordIds.some((id) => elsewhere.sessions.has(id)))
          ) {
            options.onElsewhere()
          }
        })
        unwatchElsewhere = () => {
          panes?.()
          records()
        }
      } else if (!watching && unwatchElsewhere) {
        unwatchElsewhere()
        unwatchElsewhere = undefined
      }
    },
    close() {
      if (closed) {
        return
      }
      closed = true
      unwatchActivity?.()
      unwatchActivity = undefined
      unwatchElsewhere?.()
      unwatchElsewhere = undefined
      options.elsewhereActivity?.release()
    }
  }
}
