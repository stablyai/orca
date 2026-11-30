import type { OrchestrationDb } from '../orchestration-db'

/** Whether the Dispatch's coordinator was already told of a model wait at this journal head: a
 *  watch begun after an Orca restart over an unchanged journal is the same quiet. */
export function modelWaitToldAtHead(
  db: OrchestrationDb,
  dispatchId: string,
  journalHead: string
): boolean {
  const row = db.db
    .prepare(
      `SELECT 1 FROM messages
        WHERE json_valid(payload)
          AND json_extract(payload, '$.dispatchId') = ?
          AND json_extract(payload, '$.journalHead') = ?
        LIMIT 1`
    )
    .get(dispatchId, journalHead)
  return row !== undefined
}
