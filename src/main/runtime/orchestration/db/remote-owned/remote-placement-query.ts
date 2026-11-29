import type { OrchestrationDb } from '../orchestration-db'
import type { RemotePlacementRow } from './remote-placement-hold'

export function getRemotePlacement(
  db: OrchestrationDb,
  taskId: string
): RemotePlacementRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  return db.db.prepare('SELECT * FROM remote_placements WHERE task_id = ?').get(taskId) as
    | RemotePlacementRow
    | undefined
}
