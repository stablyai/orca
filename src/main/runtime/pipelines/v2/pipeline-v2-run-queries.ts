import type Database from '../../../sqlite/sync-database'
import { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import {
  PipelineV2Event,
  type PipelineV2EventPage
} from '../../../../shared/pipelines/v2/pipeline-v2-results'

export function pipelineV2RunPage(
  db: Database.Database,
  projectId: string,
  cursor: number,
  limit: number
) {
  const rows = db
    .prepare(
      "SELECT rowid,data FROM pipeline_runs_v2 WHERE json_extract(data,'$.workspace.projectId')=? AND rowid>? ORDER BY rowid LIMIT ?"
    )
    .all(projectId, cursor, limit + 1)
  return rows.map((row) => ({
    cursor: Number(row.rowid),
    run: PipelineV2Run.parse(JSON.parse(String(row.data)))
  }))
}

export function pipelineV2EventPage(
  db: Database.Database,
  id: string,
  cursor: number,
  limit: number
): PipelineV2EventPage {
  const rows = db
    .prepare(
      `SELECT json_extract(run.data, '$.eventSequence') AS watermark, event.data
       FROM pipeline_runs_v2 AS run
       LEFT JOIN (
         SELECT sequence, data FROM pipeline_events_v2
         WHERE run_id = ? AND sequence > ? ORDER BY sequence LIMIT ?
       ) AS event ON 1 = 1
       WHERE run.id = ? ORDER BY event.sequence`
    )
    .all(id, cursor, limit + 1, id)
  const watermark = rows[0]?.watermark
  if (watermark === undefined) {
    throw new Error('pipeline_not_found')
  }
  const eventRows = rows[0].data === null ? [] : rows
  const events = eventRows
    .slice(0, limit)
    .map((row) => PipelineV2Event.parse(JSON.parse(String(row.data))))
  return {
    events,
    cursor: events.at(-1)?.sequence ?? cursor,
    hasMore: eventRows.length > limit,
    latestSequence: PipelineV2Run.shape.eventSequence.parse(watermark)
  }
}
