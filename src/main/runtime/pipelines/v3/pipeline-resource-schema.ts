import type Database from '../../../sqlite/sync-database'

export function initializePipelineResourceSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pipeline_schema (
      component TEXT PRIMARY KEY, version INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO pipeline_schema (component, version) VALUES ('pipeline-resources-v3', 1);
  `)
  const version = db
    .prepare("SELECT version FROM pipeline_schema WHERE component = 'pipeline-resources-v3'")
    .get()
  if (version?.version !== 1) {
    throw new Error('pipeline_resource_schema_unsupported')
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS pipeline_resource_claims (
      fence INTEGER PRIMARY KEY AUTOINCREMENT,
      slot_key TEXT NOT NULL,
      attempt_key TEXT NOT NULL UNIQUE,
      claim TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('held', 'unknown', 'released')),
      outcome TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS pipeline_resource_claims_active
      ON pipeline_resource_claims (slot_key) WHERE state != 'released';
    CREATE TABLE IF NOT EXISTS pipeline_resource_facts (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      fact_id TEXT NOT NULL UNIQUE,
      run_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      digest TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pipeline_resource_facts_run
      ON pipeline_resource_facts (run_id, sequence);
    CREATE TABLE IF NOT EXISTS pipeline_fixture_reports (
      slot_key TEXT PRIMARY KEY,
      owner_fence INTEGER NOT NULL,
      identity TEXT NOT NULL,
      content TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pipeline_fixture_report_effects (
      slot_key TEXT NOT NULL,
      effect_key TEXT NOT NULL,
      fence INTEGER NOT NULL UNIQUE,
      request TEXT NOT NULL,
      result TEXT NOT NULL,
      PRIMARY KEY (slot_key, effect_key)
    );
    CREATE TABLE IF NOT EXISTS pipeline_fixture_report_cleanups (
      attempt_key TEXT PRIMARY KEY,
      request TEXT NOT NULL,
      result TEXT NOT NULL
    );
  `)
}
