import type Database from '../../../sqlite/sync-database'
import { ensureBotBudgetLineageSchema } from './journal-bot-budget-lineage-schema'

export function ensureJournalBotBudgetSchema(db: Database.Database, now = Date.now()): void {
  const hadSessionOwners = Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='bot_budget_session_owners'"
      )
      .get()
  )
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_budget_coverage (
      id INTEGER PRIMARY KEY CHECK(id=1), started_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bot_budget_policies (
      bot_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL, limit_microusd INTEGER NOT NULL,
      timezone TEXT NOT NULL, revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bot_budget_days (
      bot_id TEXT NOT NULL, timezone TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
      PRIMARY KEY(bot_id,timezone,starts_at)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS bot_budget_session_owners (
      bot_id TEXT NOT NULL, session_id TEXT NOT NULL, PRIMARY KEY(bot_id,session_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS bot_budget_session_owners_session ON bot_budget_session_owners(session_id,bot_id);
    CREATE TABLE IF NOT EXISTS bot_budget_admissions (
      id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, session_id TEXT NOT NULL, epoch TEXT NOT NULL,
      input_item_id TEXT NOT NULL, sequence INTEGER NOT NULL, admitted_at INTEGER NOT NULL,
      provider TEXT NOT NULL, model TEXT, fence INTEGER NOT NULL, completed_at INTEGER, had_usage INTEGER NOT NULL DEFAULT 0,
      metering_complete INTEGER NOT NULL DEFAULT 0, unavailable INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS bot_budget_admissions_bot ON bot_budget_admissions(bot_id,admitted_at);
    CREATE INDEX IF NOT EXISTS bot_budget_admissions_input ON bot_budget_admissions(session_id,epoch,input_item_id,sequence);
    CREATE INDEX IF NOT EXISTS bot_budget_admissions_owner_fence ON bot_budget_admissions(session_id,fence);
    CREATE TABLE IF NOT EXISTS bot_budget_events (
      provider TEXT NOT NULL, source_id TEXT NOT NULL, event_id TEXT NOT NULL,
      admission_id TEXT NOT NULL, bot_id TEXT NOT NULL, occurred_at INTEGER NOT NULL,
      model TEXT, tokens_json TEXT NOT NULL, cost_microusd INTEGER, observation_json TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(provider,event_id)
    );
    CREATE INDEX IF NOT EXISTS bot_budget_events_day ON bot_budget_events(bot_id,occurred_at);
    CREATE INDEX IF NOT EXISTS bot_budget_events_source_admission ON bot_budget_events(provider,source_id,admission_id);
    CREATE TABLE IF NOT EXISTS bot_budget_unavailable (
      bot_id TEXT NOT NULL, source_id TEXT NOT NULL, started_at INTEGER NOT NULL,
      completed_at INTEGER, PRIMARY KEY(bot_id,source_id)
    );
    CREATE INDEX IF NOT EXISTS bot_budget_unavailable_source ON bot_budget_unavailable(source_id,bot_id);
    CREATE INDEX IF NOT EXISTS bot_budget_unavailable_active ON bot_budget_unavailable(bot_id,source_id) WHERE completed_at IS NULL;
    CREATE TABLE IF NOT EXISTS bot_budget_source_ends (
      source_id TEXT NOT NULL,incarnation TEXT NOT NULL,observed_at INTEGER NOT NULL,never_started INTEGER NOT NULL,
      PRIMARY KEY(source_id,incarnation)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS bot_budget_unavailable_history (
      bot_id TEXT NOT NULL, source_id TEXT NOT NULL, incarnation TEXT NOT NULL,
      started_at INTEGER NOT NULL, completed_at INTEGER,
      PRIMARY KEY(bot_id,source_id,incarnation)
    );
    CREATE INDEX IF NOT EXISTS bot_budget_unavailable_history_bot ON bot_budget_unavailable_history(bot_id,started_at,completed_at);
    CREATE INDEX IF NOT EXISTS bot_budget_unavailable_history_active ON bot_budget_unavailable_history(bot_id,source_id) WHERE completed_at IS NULL;
    CREATE INDEX IF NOT EXISTS bot_budget_unavailable_history_source ON bot_budget_unavailable_history(source_id,incarnation,bot_id);
    CREATE TABLE IF NOT EXISTS bot_budget_checkpoints (
      provider TEXT NOT NULL, source_id TEXT NOT NULL, bot_id TEXT NOT NULL, admission_id TEXT NOT NULL,
      cost_microusd INTEGER NOT NULL, result_index INTEGER, observed_at INTEGER NOT NULL,
      PRIMARY KEY(provider,source_id)
    );
    CREATE TABLE IF NOT EXISTS bot_budget_sources (
      provider TEXT NOT NULL, source_id TEXT NOT NULL, totals_json TEXT NOT NULL,
      observed_at INTEGER NOT NULL, bot_id TEXT, admission_id TEXT, PRIMARY KEY(provider,source_id)
    );
  `)
  const eventColumns = db.prepare('PRAGMA table_info(bot_budget_events)').all()
  if (!eventColumns.some((column) => column.name === 'observation_json')) {
    db.exec("ALTER TABLE bot_budget_events ADD COLUMN observation_json TEXT NOT NULL DEFAULT ''")
  }
  if (!eventColumns.some((column) => column.name === 'baseline_advanced')) {
    db.exec('ALTER TABLE bot_budget_events ADD COLUMN baseline_advanced INTEGER NOT NULL DEFAULT 0')
  }
  const gapColumns = db.prepare('PRAGMA table_info(bot_budget_unavailable)').all()
  const addIncarnation = !gapColumns.some((column) => column.name === 'incarnation')
  const addObservedAt = !gapColumns.some((column) => column.name === 'observed_at')
  if (addIncarnation || addObservedAt) {
    db.exec('SAVEPOINT bot_budget_gap_columns')
    try {
      if (addIncarnation) {
        db.exec(
          "ALTER TABLE bot_budget_unavailable ADD COLUMN incarnation TEXT NOT NULL DEFAULT ''"
        )
      }
      if (addObservedAt) {
        db.exec(
          'ALTER TABLE bot_budget_unavailable ADD COLUMN observed_at INTEGER NOT NULL DEFAULT 0'
        )
        db.exec('UPDATE bot_budget_unavailable SET observed_at=COALESCE(completed_at,started_at)')
      }
      db.exec('RELEASE bot_budget_gap_columns')
    } catch (error) {
      db.exec('ROLLBACK TO bot_budget_gap_columns; RELEASE bot_budget_gap_columns')
      throw error
    }
  }
  const sourceColumns = db.prepare('PRAGMA table_info(bot_budget_sources)').all()
  if (!sourceColumns.some((column) => column.name === 'bot_id')) {
    db.exec('ALTER TABLE bot_budget_sources ADD COLUMN bot_id TEXT')
  }
  if (!sourceColumns.some((column) => column.name === 'admission_id')) {
    db.exec('ALTER TABLE bot_budget_sources ADD COLUMN admission_id TEXT')
  }
  const admissionColumns = db.prepare('PRAGMA table_info(bot_budget_admissions)').all()
  if (!admissionColumns.some((column) => column.name === 'fence')) {
    db.exec('ALTER TABLE bot_budget_admissions ADD COLUMN fence INTEGER NOT NULL DEFAULT 0')
  }
  if (!hadSessionOwners) {
    db.exec(
      'INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id) SELECT DISTINCT bot_id,session_id FROM bot_budget_admissions'
    )
  }
  // Even an ignored insert fails on a database opened read-only.
  if (!db.prepare('SELECT 1 FROM bot_budget_coverage WHERE id=1').get()) {
    db.prepare('INSERT INTO bot_budget_coverage(id,started_at) VALUES(1,?)').run(now)
  }
  ensureBotBudgetLineageSchema(db)
}
