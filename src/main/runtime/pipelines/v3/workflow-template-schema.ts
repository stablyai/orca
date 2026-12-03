import type Database from '../../../sqlite/sync-database'

export function initializeWorkflowTemplateSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pipeline_workflow_drafts (
      project_id TEXT NOT NULL, draft_id TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (project_id, draft_id)
    );
    CREATE TABLE IF NOT EXISTS pipeline_workflow_releases (
      project_id TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
      digest TEXT NOT NULL, envelope TEXT NOT NULL, PRIMARY KEY (project_id, id, version)
    );
    CREATE TABLE IF NOT EXISTS pipeline_workflow_previews (
      id TEXT PRIMARY KEY, body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pipeline_workflow_requests (
      project_id TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL,
      receipt TEXT NOT NULL, PRIMARY KEY (project_id, request_id)
    );
    CREATE TABLE IF NOT EXISTS pipeline_workflow_engine_runs (
      run_id TEXT PRIMARY KEY, request_digest TEXT NOT NULL, body TEXT NOT NULL
    );
  `)
}
