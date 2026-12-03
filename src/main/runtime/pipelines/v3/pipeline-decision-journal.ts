import {
  PipelineDecisionRecord,
  type PipelineDecisionSubject
} from '../../../../shared/pipelines/v3/pipeline-decision-record'
import type Database from '../../../sqlite/sync-database'

export function initializePipelineDecisionSchema(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS pipeline_transition_decisions_v3 (
    host_id TEXT NOT NULL,
    workspace_instance_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    input_revision INTEGER NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (host_id, workspace_instance_id, run_id, input_revision)
  )`)
}

type DecisionScope = Pick<
  PipelineDecisionSubject,
  'hostId' | 'workspaceInstanceId' | 'runId' | 'runRevision'
>

export class PipelineDecisionJournal {
  constructor(private readonly db: Database.Database) {}

  read({ hostId, workspaceInstanceId, runId, runRevision }: DecisionScope) {
    const row = this.db
      .prepare(`SELECT record FROM pipeline_transition_decisions_v3
      WHERE host_id = ? AND workspace_instance_id = ? AND run_id = ? AND input_revision = ?`)
      .get(hostId, workspaceInstanceId, runId, runRevision)
    return typeof row?.record === 'string'
      ? PipelineDecisionRecord.parse(JSON.parse(row.record))
      : undefined
  }

  history({ hostId, workspaceInstanceId, runId, runRevision }: DecisionScope) {
    return this.db
      .prepare(`SELECT record FROM pipeline_transition_decisions_v3
        WHERE host_id = ? AND workspace_instance_id = ? AND run_id = ? AND input_revision < ?
        ORDER BY input_revision DESC LIMIT 32`)
      .all(hostId, workspaceInstanceId, runId, runRevision)
      .map(({ record }) => PipelineDecisionRecord.parse(JSON.parse(String(record))))
      .toReversed()
  }

  // The run journal owns the transaction and the current revision fence.
  record(decision: PipelineDecisionRecord): PipelineDecisionRecord {
    const checked = PipelineDecisionRecord.parse(decision)
    const { hostId, workspaceInstanceId, runId, runRevision } = checked.subject
    const bytes = JSON.stringify(checked)
    const insert = this.db
      .prepare(`INSERT INTO pipeline_transition_decisions_v3
      (host_id, workspace_instance_id, run_id, input_revision, record) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (host_id, workspace_instance_id, run_id, input_revision) DO NOTHING`)
      .run(hostId, workspaceInstanceId, runId, runRevision, bytes)
    if (insert.changes === 0 && JSON.stringify(this.read(checked.subject)) !== bytes) {
      throw new Error('pipeline_decision_conflict')
    }
    return checked
  }
}
