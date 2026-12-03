import type Database from '../../../sqlite/sync-database'
import { assertPipelineV2SchemaSupported } from '../pipeline-store-file'
import { PipelineV2OwnerHistory } from './pipeline-v2-owner-history'

export function initializePipelineV2JournalSchema(db: Database.Database) {
  assertPipelineV2SchemaSupported(db)
  db.exec('SAVEPOINT pipeline_v2_schema')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS pipeline_schema (component TEXT PRIMARY KEY, version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pipeline_runs_v2 (id TEXT PRIMARY KEY, instance_id TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pipeline_requests_v2 (request_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, digest TEXT NOT NULL, receipt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pipeline_events_v2 (run_id TEXT NOT NULL, sequence INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (run_id, sequence));`)
    db.prepare('INSERT OR REPLACE INTO pipeline_schema (component, version) VALUES (?, ?)').run(
      'pipelines-v2',
      3
    )
    const decisions = new PipelineV2OwnerHistory(db)
    db.exec('RELEASE pipeline_v2_schema')
    return decisions
  } catch (error) {
    db.exec('ROLLBACK TO pipeline_v2_schema')
    db.exec('RELEASE pipeline_v2_schema')
    throw error
  }
}
