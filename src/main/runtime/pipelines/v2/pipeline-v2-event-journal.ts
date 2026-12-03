import type Database from '../../../sqlite/sync-database'
import {
  PIPELINE_EVENT_STREAM_VERSION as schemaVersion,
  PipelineEventSourceFact,
  type PipelineEventCursor,
  type PipelineEventFact,
  type PipelineEventPage,
  type PipelineEventSnapshot,
  type PipelineEventsLost,
  PipelineEventSourceOrigin
} from '../../../../shared/pipelines/v2/pipeline-event-stream-contract'
import { samePipelineEventPartition } from '../../../../shared/pipelines/v2/pipeline-event-cursor'
import type { PipelineV2Run } from '../../../../shared/pipelines/v2/pipeline-v2-run-contracts'
import { operationSha256 } from '../v3/pipeline-operation-registry'
import { readPipelineEventSourceRows } from './pipeline-v2-event-journal-sources'
import { pipelineV2EventSnapshot, projectPipelineV2Event } from './pipeline-v2-event-projection'
import { pipelineV2EventPage } from './pipeline-v2-run-queries'

const SOURCE_LIMIT = 16
export type PipelineV2EventReadScope = {
  hostId: string
  runId: string
  workspace: Pick<PipelineV2Run['workspace'], 'id' | 'instanceId' | 'projectId' | 'hostId'>
}
type PageRead = PipelineV2EventReadScope & { cursor: PipelineEventCursor; limit: number }

function loss(
  deliveredCursor: PipelineEventCursor,
  reason: 'cursor_expired' | 'generation_changed'
): PipelineEventsLost {
  return { schemaVersion, type: 'events_lost', recovery: 'reset', reason, deliveredCursor }
}

export class PipelineV2EventJournal {
  constructor(
    private readonly db: Database.Database,
    private readonly readRun: (id: string) => PipelineV2Run
  ) {
    db.exec(`
      INSERT OR IGNORE INTO pipeline_schema (component, version)
        VALUES ('pipeline-event-stream', 1);
    `)
    const schema = db
      .prepare("SELECT version FROM pipeline_schema WHERE component = 'pipeline-event-stream'")
      .get()
    if (schema?.version !== 1) {
      throw new Error('pipeline_event_stream_schema_unsupported')
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS pipeline_event_stream_checkpoints (
        run_id TEXT NOT NULL,
        origin TEXT NOT NULL,
        source_sequence INTEGER NOT NULL,
        PRIMARY KEY (run_id, origin)
      );
      CREATE TABLE IF NOT EXISTS pipeline_event_stream_links (
        run_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        ordinal INTEGER NOT NULL,
        v2_sequence INTEGER NOT NULL,
        origin TEXT NOT NULL,
        fact_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (run_id, sequence),
        UNIQUE (run_id, origin, fact_id)
      );
    `)
  }

  snapshot(input: PipelineV2EventReadScope): PipelineEventSnapshot {
    return this.transaction(input, (_run, snapshot, ordinal) => {
      snapshot.watermark.sequence += this.project(snapshot, ordinal)
      return snapshot
    })
  }

  page(input: PageRead): PipelineEventPage | PipelineEventsLost {
    const { cursor, limit } = input
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new Error('pipeline_cursor_invalid')
    }
    return this.transaction(input, (run, snapshot, ordinal) => {
      if (!samePipelineEventPartition(cursor.scope, snapshot.watermark.scope)) {
        throw new Error('pipeline_cursor_scope_mismatch')
      }
      if (cursor.scope.streamGeneration !== snapshot.watermark.scope.streamGeneration) {
        return loss(cursor, 'generation_changed')
      }
      if (cursor.sequence > snapshot.watermark.sequence + ordinal) {
        throw new Error('pipeline_cursor_invalid')
      }
      snapshot.watermark.sequence += this.project(snapshot, ordinal)
      return this.readPage(run, snapshot.watermark, cursor, limit)
    })
  }

  private project(snapshot: PipelineEventSnapshot, ordinal: number): number {
    for (const origin of PipelineEventSourceOrigin.options) {
      ordinal = this.projectSource(snapshot, origin, ordinal)
    }
    return ordinal
  }

  private projectSource(
    snapshot: PipelineEventSnapshot,
    origin: PipelineEventSourceOrigin,
    ordinal: number
  ): number {
    const { scope, sequence: nativeSequence } = snapshot.watermark
    const { runId } = scope
    const checkpoint = this.db
      .prepare(
        'SELECT source_sequence FROM pipeline_event_stream_checkpoints WHERE run_id = ? AND origin = ?'
      )
      .get(runId, origin)
    const rows = readPipelineEventSourceRows(
      this.db,
      origin,
      runId,
      Number(checkpoint?.source_sequence ?? 0),
      SOURCE_LIMIT
    )
    const tail = rows.at(-1)
    if (!tail) {
      return ordinal
    }
    for (const { factId, payload } of rows) {
      const digest = operationSha256(JSON.stringify(payload))
      const sequence = nativeSequence + ordinal + 1
      const { cursor: _cursor, ...event } = PipelineEventSourceFact.parse({
        schemaVersion,
        type: 'source',
        change: 'source',
        cursor: { scope, sequence },
        link: { origin, runId, factId, digest },
        source: payload,
        run: snapshot.run
      })
      const inserted = this.db
        .prepare(`
          INSERT INTO pipeline_event_stream_links
            (run_id, sequence, ordinal, v2_sequence, origin, fact_id, digest, data)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (run_id, origin, fact_id) DO NOTHING
        `)
        .run(
          runId,
          sequence,
          ordinal + 1,
          nativeSequence,
          origin,
          factId,
          digest,
          JSON.stringify(event)
        )
      if (inserted.changes === 1) {
        ordinal++
      } else {
        const prior = this.db
          .prepare(
            'SELECT digest FROM pipeline_event_stream_links WHERE run_id = ? AND origin = ? AND fact_id = ?'
          )
          .get(runId, origin, factId)
        if (prior?.digest !== digest) {
          throw new Error('pipeline_event_source_identity_conflict')
        }
      }
    }
    this.db
      .prepare(`
        INSERT INTO pipeline_event_stream_checkpoints (run_id, origin, source_sequence)
        VALUES (?, ?, ?) ON CONFLICT (run_id, origin) DO UPDATE
        SET source_sequence = excluded.source_sequence
      `)
      .run(runId, origin, tail.sequence)
    return ordinal
  }

  private readPage(
    run: PipelineV2Run,
    watermark: PipelineEventCursor,
    cursor: PipelineEventCursor,
    limit: number
  ): PipelineEventPage | PipelineEventsLost {
    const { scope } = watermark
    if (cursor.sequence === watermark.sequence) {
      return { schemaVersion, type: 'page', watermark, events: [] }
    }
    // Native facts retain their v2 sequence plus the number of links already passed.
    let ordinal = this.ordinalAt(run.id, cursor.sequence)
    const native = pipelineV2EventPage(this.db, run.id, cursor.sequence - ordinal, limit).events
    const linked = this.db
      .prepare(`
        SELECT sequence, ordinal, v2_sequence, data FROM pipeline_event_stream_links
        WHERE run_id = ? AND sequence > ? ORDER BY sequence LIMIT ?
      `)
      .all(run.id, cursor.sequence, limit)
    const events: PipelineEventFact[] = []
    let nextNative = 0
    let nextLink = 0
    const end = Math.min(watermark.sequence, cursor.sequence + limit)
    for (let sequence = cursor.sequence + 1; sequence <= end; sequence++) {
      const link = linked[nextLink]
      if (link?.sequence === sequence) {
        if (link.ordinal !== ordinal + 1 || link.v2_sequence !== sequence - ordinal - 1) {
          return loss(cursor, 'cursor_expired')
        }
        const fact = PipelineEventSourceFact.parse({
          ...JSON.parse(String(link.data)),
          cursor: { scope, sequence }
        })
        if (fact.link.runId !== scope.runId) {
          return loss(cursor, 'cursor_expired')
        }
        events.push(fact)
        ordinal++
        nextLink++
        continue
      }
      const event = native[nextNative++]
      if (
        !event ||
        event.sequence !== sequence - ordinal ||
        event.runId !== run.id ||
        event.workspaceInstanceId !== scope.workspaceInstanceId ||
        (link && Number(link.v2_sequence) < event.sequence)
      ) {
        return loss(cursor, 'cursor_expired')
      }
      events.push({ ...projectPipelineV2Event(event, run, scope), cursor: { scope, sequence } })
    }
    return { schemaVersion, type: 'page', watermark, events }
  }

  private ordinalAt(runId: string, sequence: number): number {
    const row = this.db
      .prepare(`
        SELECT ordinal FROM pipeline_event_stream_links
        WHERE run_id = ? AND sequence <= ? ORDER BY sequence DESC LIMIT 1
      `)
      .get(runId, sequence)
    return Number(row?.ordinal ?? 0)
  }

  private transaction<T>(
    input: PipelineV2EventReadScope,
    read: (run: PipelineV2Run, snapshot: PipelineEventSnapshot, ordinal: number) => T
  ): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const run = this.readRun(input.runId)
      const workspace = input.workspace
      if (
        run.workspace.id !== workspace.id ||
        run.workspace.instanceId !== workspace.instanceId ||
        run.workspace.projectId !== workspace.projectId ||
        run.workspace.hostId !== workspace.hostId
      ) {
        throw new Error('pipeline_workspace_instance_changed')
      }
      const snapshot = pipelineV2EventSnapshot(run, input.hostId)
      const response = read(run, snapshot, this.ordinalAt(run.id, Number.MAX_SAFE_INTEGER))
      this.db.exec('COMMIT')
      return response
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    }
  }
}
