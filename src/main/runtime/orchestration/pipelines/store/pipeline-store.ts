// Pipeline run state, in its own database file; this SQL runs only inside the pipeline store worker.
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import SyncDatabase from '../../../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../../../sqlite/harden-database-files'
import type {
  NewPipelineAttempt,
  NewPipelineRun,
  PipelineRunRow,
  PipelineRunStatus,
  PipelineRunSummary,
  PipelineStageKey,
  PipelineStageRow,
  PipelineStageStatus
} from './pipeline-store-protocol'

const STAGE_TABLE = `
  CREATE TABLE IF NOT EXISTS pipeline_stage_runs (
    pipeline_run_id TEXT NOT NULL REFERENCES pipeline_runs(run_id) ON DELETE CASCADE,
    stage_id TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1,
    task_id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('agent', 'command', 'gate')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'starting', 'running', 'waiting', 'completed', 'failed', 'cancelled')),
    started_at TEXT,
    ended_at TEXT,
    result TEXT CHECK (result IS NULL OR json_valid(result)),
    origin TEXT CHECK (origin IS NULL OR json_valid(origin)),
    PRIMARY KEY (pipeline_run_id, stage_id, attempt)
  );
`

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS pipeline_runs (
    run_id TEXT PRIMARY KEY,
    pipeline_id TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('repo', 'user')),
    def_hash TEXT NOT NULL,
    def_snapshot TEXT NOT NULL CHECK (json_valid(def_snapshot)),
    trigger TEXT NOT NULL DEFAULT 'manual',
    status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelling', 'cancelled')),
    reason TEXT,
    spend_usd REAL,
    repo_id TEXT NOT NULL,
    worktree_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_pipeline_runs_status ON pipeline_runs(status);
  ${STAGE_TABLE}
`

const SCHEMA_VERSION = 1

/** Version 0 had no fix attempts, gates or Run reasons; its stage CHECKs need a table rebuild. */
function migrateFromVersion0(db: SyncDatabase): void {
  db.exec(`
    ALTER TABLE pipeline_runs ADD COLUMN reason TEXT;
    ALTER TABLE pipeline_stage_runs RENAME TO pipeline_stage_runs_v0;
    ${STAGE_TABLE}
    INSERT INTO pipeline_stage_runs
      (pipeline_run_id, stage_id, attempt, task_id, kind, status, started_at, ended_at, result)
      SELECT pipeline_run_id, stage_id, attempt, task_id, kind, status, started_at, ended_at, result
      FROM pipeline_stage_runs_v0 ORDER BY rowid;
    DROP TABLE pipeline_stage_runs_v0;
  `)
}

function migrate(db: SyncDatabase): void {
  const version = Number(db.pragma('user_version', { simple: true }) ?? 0)
  if (version > SCHEMA_VERSION) {
    throw new Error('pipelines.db was written by a newer Orca; update Orca to run pipelines')
  }
  if (version === SCHEMA_VERSION) {
    return
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'pipeline_runs'").get()) {
      migrateFromVersion0(db)
    }
    db.exec(SCHEMA)
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

const SUMMARY_COLUMNS =
  'run_id, pipeline_id, source, def_hash, trigger, status, reason, spend_usd, repo_id, worktree_id, created_at, updated_at'

export class PipelineStore {
  private constructor(private readonly db: SyncDatabase) {}

  static open(path: string): PipelineStore {
    mkdirSync(dirname(path), { recursive: true })
    const db = new SyncDatabase(path, { timeout: 5000 })
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
    `)
    migrate(db)
    hardenSqliteDatabaseFiles(path)
    return new PipelineStore(db)
  }

  createRun(run: NewPipelineRun): PipelineRunRow {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db
        .prepare(`INSERT INTO pipeline_runs
          (run_id, pipeline_id, source, def_hash, def_snapshot, status, repo_id, worktree_id)
          VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`)
        .run(
          run.run_id,
          run.pipeline_id,
          run.source,
          run.def_hash,
          run.def_snapshot,
          run.repo_id,
          run.worktree_id
        )
      const insert = this.db.prepare(`INSERT INTO pipeline_stage_runs
        (pipeline_run_id, stage_id, task_id, kind, status, ended_at, result)
        VALUES (?, ?, ?, ?, ?, CASE WHEN ? THEN datetime('now') END, ?)`)
      for (const stage of run.stages) {
        insert.run(
          run.run_id,
          stage.stageId,
          stage.taskId,
          stage.kind,
          stage.skipped ? 'completed' : 'pending',
          Number(stage.skipped),
          stage.skipped ? '{"skipped":true}' : null
        )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.getRun(run.run_id)!
  }

  getRun(runId: string): PipelineRunRow | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SCHEMA owns every column of PipelineRunRow and its constraints.
    return (this.db.prepare('SELECT * FROM pipeline_runs WHERE run_id = ?').get(runId) ??
      null) as PipelineRunRow | null
  }

  listRuns(repoId: string | null): PipelineRunSummary[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SUMMARY_COLUMNS is PipelineRunRow without its snapshot.
    return this.db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM pipeline_runs WHERE ? IS NULL OR repo_id = ?
         ORDER BY created_at DESC, run_id LIMIT 100`
      )
      .all(repoId, repoId) as PipelineRunSummary[]
  }

  stages(runId: string): PipelineStageRow[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SCHEMA owns every column of PipelineStageRow and its constraints.
    return this.db
      .prepare('SELECT * FROM pipeline_stage_runs WHERE pipeline_run_id = ? ORDER BY rowid')
      .all(runId) as PipelineStageRow[]
  }

  setStage(stage: PipelineStageKey, status: PipelineStageStatus, result: string | null): null {
    this.db
      .prepare(`UPDATE pipeline_stage_runs SET status = ?,
        started_at = CASE WHEN ? IN ('starting', 'running') THEN COALESCE(started_at, datetime('now')) ELSE started_at END,
        ended_at = CASE WHEN ? IN ('completed', 'failed', 'cancelled') THEN datetime('now') ELSE ended_at END,
        result = COALESCE(?, result) WHERE pipeline_run_id = ? AND stage_id = ? AND attempt = ?`)
      .run(status, status, status, result, stage.pipeline_run_id, stage.stage_id, stage.attempt)
    return null
  }

  claimStage(
    stage: PipelineStageKey,
    from: PipelineStageStatus,
    status: PipelineStageStatus,
    result: string | null
  ): boolean {
    const claimed = this.db
      .prepare(`UPDATE pipeline_stage_runs SET status = ?, ended_at = datetime('now'),
        result = COALESCE(?, result)
        WHERE pipeline_run_id = ? AND stage_id = ? AND attempt = ? AND status = ?`)
      .run(status, result, stage.pipeline_run_id, stage.stage_id, stage.attempt, from)
    return Number(claimed.changes) === 1
  }

  addAttempts(runId: string, attempts: NewPipelineAttempt[]): null {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const insert = this.db.prepare(`INSERT INTO pipeline_stage_runs
        (pipeline_run_id, stage_id, attempt, task_id, kind, status, origin)
        VALUES (?, ?, ?, ?, ?, 'pending', ?)`)
      for (const attempt of attempts) {
        insert.run(
          runId,
          attempt.stageId,
          attempt.attempt,
          attempt.taskId,
          attempt.kind,
          JSON.stringify(attempt.origin)
        )
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return null
  }

  setStatus(runId: string, status: PipelineRunStatus, reason: string | null = null): null {
    this.db
      .prepare(
        "UPDATE pipeline_runs SET status = ?, reason = COALESCE(?, reason), updated_at = datetime('now') WHERE run_id = ?"
      )
      .run(status, reason, runId)
    return null
  }

  activeRunIds(): string[] {
    return this.db
      .prepare("SELECT run_id FROM pipeline_runs WHERE status IN ('running', 'cancelling')")
      .all()
      .map((row) => String(row.run_id))
  }

  close(): void {
    this.db.close()
  }
}
