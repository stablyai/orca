import type Database from '../../../sqlite/sync-database'

export function ensureBotBudgetLineageSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_budget_lineage_records(session_id TEXT PRIMARY KEY,signature TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bot_budget_lineage_edges(
      parent_id TEXT NOT NULL,child_id TEXT NOT NULL,PRIMARY KEY(parent_id,child_id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS bot_budget_lineage_sources(
      source_id TEXT NOT NULL,session_id TEXT NOT NULL,PRIMARY KEY(source_id,session_id)
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS bot_budget_owner_descendants AFTER INSERT ON bot_budget_session_owners BEGIN
      INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id)
      SELECT NEW.bot_id,id FROM (
        WITH RECURSIVE descendants(id) AS (
          SELECT child_id FROM bot_budget_lineage_edges WHERE parent_id=NEW.session_id
          UNION SELECT edge.child_id FROM bot_budget_lineage_edges edge JOIN descendants ON edge.parent_id=descendants.id
        ) SELECT id FROM descendants
      );
    END;
    CREATE TRIGGER IF NOT EXISTS bot_budget_edge_owners AFTER INSERT ON bot_budget_lineage_edges BEGIN
      INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id)
      SELECT bot_id,NEW.child_id FROM bot_budget_session_owners WHERE session_id=NEW.parent_id;
    END;
    CREATE TRIGGER IF NOT EXISTS bot_budget_gap_lineage AFTER INSERT ON bot_budget_unavailable BEGIN
      INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id)
      SELECT NEW.bot_id,session_id FROM bot_budget_lineage_sources WHERE source_id=NEW.source_id;
    END;
    CREATE TRIGGER IF NOT EXISTS bot_budget_checkpoint_lineage AFTER INSERT ON bot_budget_checkpoints BEGIN
      INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id)
      SELECT NEW.bot_id,session_id FROM bot_budget_lineage_sources WHERE source_id=NEW.source_id;
    END;
    CREATE TRIGGER IF NOT EXISTS bot_budget_cumulative_lineage AFTER INSERT ON bot_budget_sources WHEN NEW.bot_id IS NOT NULL BEGIN
      INSERT OR IGNORE INTO bot_budget_session_owners(bot_id,session_id)
      SELECT NEW.bot_id,session_id FROM bot_budget_lineage_sources WHERE source_id='codex:'||NEW.source_id;
    END;
  `)
}
