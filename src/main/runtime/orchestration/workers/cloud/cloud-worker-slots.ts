import { cloudChatProvider } from '../../../../../shared/agent-launch/cloud/cloud-chat-agent'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { epoch } from '../../dock/worker-dock-row-values'
import { readCloudWorker } from './cloud-worker'

export const CLOUD_WORKERS_PER_CHAT = 2

/** How long a worker Orca could not prove stopped may still be running in the cloud. */
export const UNPROVEN_STOP_HOLDS_SLOT_MS = 30 * 60_000

const OPEN_DISPATCH = new Set<unknown>(['pending', 'dispatched'])
const UNPROVEN_END = new Set<unknown>(['start_unknown', 'stop_unknown', 'abandoned'])

/** How many cloud workers this chat started that run, or may still run. */
export function cloudWorkerSlotsUsed(
  db: OrchestrationDb,
  orcaSessionId: string,
  now = Date.now()
): number {
  const rows = db.db
    .prepare(
      `SELECT w.start_options, w.state, w.updated_at, d.status
       FROM dispatch_contexts d JOIN worker_dispatches w ON w.dispatch_id = d.id
       WHERE d.creator_orca_session_id = ?
         AND json_extract(w.start_options, '$.cloud.agent') IS NOT NULL
         AND (d.status IN ('pending', 'dispatched')
           OR w.state IN ('start_unknown', 'stop_unknown', 'abandoned', 'stopped'))`
    )
    .all(orcaSessionId)
  return rows.filter((row) => {
    if (OPEN_DISPATCH.has(row.status)) {
      return true
    }
    const worker = readCloudWorker(String(row.start_options))
    const mayRun =
      UNPROVEN_END.has(row.state) || !worker || !cloudChatProvider(worker.agent).stopsTurns
    // An unreadable time counts as recent.
    return mayRun && now - (epoch(row.updated_at) ?? now) < UNPROVEN_STOP_HOLDS_SLOT_MS
  }).length
}
