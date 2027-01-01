import {
  REMOTE_WORKER_DOCK_ROWS_SQL,
  remoteDockCurrentSql,
  remoteDockProgressMs
} from '../db/remote-owned/remote-worker-dock-candidate'
import { remoteDockWhereSql } from './worker-dock-placement'

// A server-owned Dispatch has no local pane to verify or control.
export const remoteDockIdentitiesSql = (
  current: boolean
) => `SELECT json_array(rd.environment_id, ?1, 'worker', rd.dispatch_id), rd.dispatch_id,
  CASE WHEN rd.worker_state = 'stopping' THEN 'stopping'
    WHEN rd.worker_state IN ('start_unknown', 'stop_unknown') THEN 'unavailable'
    WHEN rd.worker_state = 'starting' OR rd.status = 'pending' THEN 'starting'
    ELSE 'unavailable' END,
  rd.updated_at, NULL, 0, 0, rd.worker_state, ${remoteDockProgressMs}, 1
  ${REMOTE_WORKER_DOCK_ROWS_SQL}${current ? ` AND ${remoteDockCurrentSql}` : ''}`

// The enclosing snapshot only selects paired ids when no local Dispatch owns the id.
export const remoteDockDetailsSql = `SELECT rd.dispatch_id, NULL, rd.last_failure, NULL, rd.created_at, NULL, 1,
  rd.progress_note, rd.progress_updated_at, t.spec, t.task_title, t.display_name, rd.agent, 1,
  ${remoteDockWhereSql}
  FROM json_each(?1) selected CROSS JOIN remote_dispatches rd ON rd.dispatch_id = selected.value
  JOIN tasks t ON t.id = rd.task_id AND t.run_id = rd.run_id
  WHERE NOT EXISTS (SELECT 1 FROM dispatch_contexts d WHERE d.id = rd.dispatch_id)`
