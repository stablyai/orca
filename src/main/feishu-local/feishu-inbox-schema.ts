import type Database from '../sqlite/sync-database'

export function initializeFeishuInbox(db: Database.Database): void {
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS bindings(account TEXT PRIMARY KEY, scope TEXT NOT NULL,bot TEXT NOT NULL,profile TEXT NOT NULL,app TEXT NOT NULL UNIQUE,owner TEXT,chat TEXT,pairedAt INTEGER,dm_allowlist TEXT NOT NULL DEFAULT '[]',awaiting_pair INTEGER NOT NULL DEFAULT 0,UNIQUE(scope,bot));
    CREATE TABLE IF NOT EXISTS inbox(account TEXT NOT NULL REFERENCES bindings(account) ON DELETE CASCADE,mid TEXT NOT NULL,event TEXT NOT NULL,body TEXT,first_post INTEGER,review INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account,mid),UNIQUE(account,event));
    CREATE INDEX IF NOT EXISTS pending_feishu_messages ON inbox(account) WHERE body IS NOT NULL AND review=0;
    CREATE TABLE IF NOT EXISTS reply_files(account TEXT NOT NULL,mid TEXT NOT NULL,name TEXT NOT NULL,bytes BLOB,sha256 TEXT,file_key TEXT,posted INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account,mid),FOREIGN KEY(account,mid) REFERENCES inbox(account,mid) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS review_feishu_messages ON inbox(account) WHERE review=1;
    CREATE TABLE IF NOT EXISTS refusals(account TEXT NOT NULL REFERENCES bindings(account) ON DELETE CASCADE,kind TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(account,kind,id));
    CREATE TABLE IF NOT EXISTS sender_rates(account TEXT NOT NULL REFERENCES bindings(account) ON DELETE CASCADE,sender TEXT NOT NULL,window_start INTEGER NOT NULL,count INTEGER NOT NULL,PRIMARY KEY(account,sender));
    CREATE TABLE IF NOT EXISTS busy_notices(account TEXT NOT NULL REFERENCES bindings(account) ON DELETE CASCADE,sender TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(account,sender));
    CREATE TABLE IF NOT EXISTS group_topics(account TEXT NOT NULL REFERENCES bindings(account) ON DELETE CASCADE,group_key TEXT NOT NULL,created_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,PRIMARY KEY(account,group_key));`)
  if (
    !db
      .prepare('PRAGMA table_info(reply_files)')
      .all()
      .some((c) => c.name === 'sha256')
  ) {
    db.exec('ALTER TABLE reply_files ADD COLUMN sha256 TEXT')
  }
  if (
    !db
      .prepare('PRAGMA table_info(bindings)')
      .all()
      .some((c) => c.name === 'sealed_secret')
  ) {
    db.exec('ALTER TABLE bindings ADD COLUMN sealed_secret TEXT')
  }
  if (
    !db
      .prepare('PRAGMA table_info(bindings)')
      .all()
      .some((c) => c.name === 'dm_allowlist')
  ) {
    db.exec("ALTER TABLE bindings ADD COLUMN dm_allowlist TEXT NOT NULL DEFAULT '[]'")
  }
  const columns = db.prepare('PRAGMA table_info(inbox)').all()
  if (!columns.some((c) => c.name === 'reply_done')) {
    db.exec('ALTER TABLE inbox ADD COLUMN reply_done INTEGER NOT NULL DEFAULT 0')
  }
  if (!columns.some((c) => c.name === 'progress')) {
    db.exec('ALTER TABLE inbox ADD COLUMN progress INTEGER NOT NULL DEFAULT 0')
  }
  if (!columns.some((c) => c.name === 'kind')) {
    db.exec("ALTER TABLE inbox ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'")
  }
  if (!columns.some((c) => c.name === 'stored_path')) {
    db.exec('ALTER TABLE inbox ADD COLUMN stored_path TEXT')
  }
  if (!columns.some((c) => c.name === 'group_route')) {
    db.exec('ALTER TABLE inbox ADD COLUMN group_route TEXT')
  }
  if (!columns.some((c) => c.name === 'group_body')) {
    db.exec('ALTER TABLE inbox ADD COLUMN group_body TEXT')
  }
  if (!columns.some((c) => c.name === 'group_key')) {
    db.exec('ALTER TABLE inbox ADD COLUMN group_key TEXT')
  }
  if (
    !db
      .prepare('PRAGMA table_info(bindings)')
      .all()
      .some((c) => c.name === 'group_policy')
  ) {
    db.exec('ALTER TABLE bindings ADD COLUMN group_policy TEXT')
  }
  if (
    !db
      .prepare('PRAGMA table_info(bindings)')
      .all()
      .some((c) => c.name === 'awaiting_pair')
  ) {
    db.exec('ALTER TABLE bindings ADD COLUMN awaiting_pair INTEGER NOT NULL DEFAULT 0')
  }
  if (!columns.some((c) => c.name === 'dm_route')) {
    db.exec('ALTER TABLE inbox ADD COLUMN dm_route TEXT')
  }
  if (!columns.some((c) => c.name === 'created_at')) {
    db.exec('ALTER TABLE inbox ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0')
  }
  if (!columns.some((c) => c.name === 'reaction_id')) {
    db.exec('ALTER TABLE inbox ADD COLUMN reaction_id TEXT')
  }
  if (!columns.some((c) => c.name === 'reaction_state')) {
    db.exec("ALTER TABLE inbox ADD COLUMN reaction_state TEXT NOT NULL DEFAULT 'none'")
  }
  if (!columns.some((c) => c.name === 'reaction_at')) {
    db.exec('ALTER TABLE inbox ADD COLUMN reaction_at INTEGER NOT NULL DEFAULT 0')
  }
  if (
    !db
      .prepare('PRAGMA table_info(group_topics)')
      .all()
      .some((c) => c.name === 'last_seen_at')
  ) {
    db.exec('ALTER TABLE group_topics ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0')
    db.exec('UPDATE group_topics SET last_seen_at=created_at WHERE last_seen_at=0')
  }
  db.prepare('UPDATE inbox SET created_at=? WHERE created_at=0').run(Date.now())
  db.exec(
    'CREATE INDEX IF NOT EXISTS pending_feishu_topics ON inbox(account,group_key) WHERE group_key IS NOT NULL AND reply_done=0'
  )
  db.exec('CREATE INDEX IF NOT EXISTS aged_feishu_messages ON inbox(created_at)')
  db.exec('CREATE INDEX IF NOT EXISTS idle_feishu_topics ON group_topics(last_seen_at)')
  db.exec(
    "CREATE INDEX IF NOT EXISTS active_feishu_reactions ON inbox(account,reaction_at) WHERE reaction_state IN ('adding','added')"
  )
  const refusalKeys = db
    .prepare('PRAGMA table_info(refusals)')
    .all()
    .filter((column) => Number(column.pk) > 0)
    .map((column) => column.name)
  if (refusalKeys.length === 1 && refusalKeys[0] === 'account') {
    try {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE refusals_by_source(account TEXT NOT NULL REFERENCES bindings(account) ON DELETE CASCADE,kind TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(account,kind,id));
        INSERT INTO refusals_by_source(account,kind,id,at) SELECT account,kind,id,at FROM refusals;
        DROP TABLE refusals;
        ALTER TABLE refusals_by_source RENAME TO refusals;
        COMMIT;`)
    } catch (error) {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  }
}
