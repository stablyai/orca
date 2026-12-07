// Strictly indexed cleanup-hold reads from active_item_links (open items and items with owed mail).
import type SyncDatabase from '../sqlite/sync-database'
import {
  buildHeldFileAncestorKeySet,
  normalizePathForContainment
} from './bot-item-file-path-containment'

export type BotItemsCleanupHoldsQuery = {
  dispatches: readonly string[]
  prs: readonly string[]
  automations: readonly string[]
  sessionIds?: readonly string[]
  /** Candidate worktree paths checked against an invalidated in-worker active file-link containment index. */
  worktreePaths?: readonly string[]
  /** Legacy flag for callers requesting the raw active file-link list directly. */
  includeFiles?: boolean
}

export type BotItemsCleanupHoldsResult = {
  dispatches: string[]
  prs: string[]
  automations: string[]
  sessionIds?: string[]
  /** Subset of queried `worktreePaths` that contain at least one active bot-item file link. */
  heldWorktreePaths: string[]
  files: string[]
  verified: boolean
}

type CachedFileHoldIndex =
  | {
      mode: 'generation'
      generation: number
      ancestorKeys: ReadonlySet<string>
    }
  | {
      mode: 'fallback'
      dataVersion: number
      totalChanges: number
      ancestorKeys: ReadonlySet<string>
    }

const fileHoldIndexByDb = new WeakMap<SyncDatabase, CachedFileHoldIndex>()

function readActiveFileLinksGeneration(db: SyncDatabase): number | null {
  try {
    const row = db.prepare('SELECT generation FROM active_file_links_meta WHERE id = 1').get()
    return typeof row?.generation === 'number' && Number.isFinite(row.generation)
      ? row.generation
      : null
  } catch {
    return null
  }
}

function readFileHoldIndex(db: SyncDatabase): ReadonlySet<string> {
  const generation = readActiveFileLinksGeneration(db)
  const cached = fileHoldIndexByDb.get(db)
  if (generation !== null) {
    if (cached?.mode === 'generation' && cached.generation === generation) {
      return cached.ancestorKeys
    }
    const filePaths = db
      .prepare(`SELECT DISTINCT ref FROM active_item_links WHERE kind = 'file'`)
      .all()
      .map((row) => String(row.ref))
    const ancestorKeys = buildHeldFileAncestorKeySet(filePaths)
    fileHoldIndexByDb.set(db, { mode: 'generation', generation, ancestorKeys })
    return ancestorKeys
  }
  const dataVersion = Number(db.pragma('data_version', { simple: true }) ?? 0)
  const totalChangesRow = db.prepare('SELECT total_changes() AS n').get()
  const totalChanges = Number(totalChangesRow?.n ?? 0)
  if (
    cached?.mode === 'fallback' &&
    cached.dataVersion === dataVersion &&
    cached.totalChanges === totalChanges
  ) {
    return cached.ancestorKeys
  }
  const filePaths = db
    .prepare(`SELECT DISTINCT ref FROM active_item_links WHERE kind = 'file'`)
    .all()
    .map((row) => String(row.ref))
  const ancestorKeys = buildHeldFileAncestorKeySet(filePaths)
  fileHoldIndexByDb.set(db, { mode: 'fallback', dataVersion, totalChanges, ancestorKeys })
  return ancestorKeys
}

const ACTIVE_FILE_LINKS_META_SQL = `
  CREATE TABLE IF NOT EXISTS active_file_links_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    generation INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  INSERT OR IGNORE INTO active_file_links_meta(id, generation) VALUES (1, 0);

  CREATE TRIGGER IF NOT EXISTS trg_active_file_links_meta_insert
  AFTER INSERT ON active_item_links
  WHEN NEW.kind = 'file'
  BEGIN
    UPDATE active_file_links_meta SET generation = generation + 1 WHERE id = 1;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_active_file_links_meta_delete
  AFTER DELETE ON active_item_links
  WHEN OLD.kind = 'file'
  BEGIN
    UPDATE active_file_links_meta SET generation = generation + 1 WHERE id = 1;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_active_file_links_meta_update
  AFTER UPDATE ON active_item_links
  WHEN OLD.kind = 'file' OR NEW.kind = 'file'
  BEGIN
    UPDATE active_file_links_meta SET generation = generation + 1 WHERE id = 1;
  END;
`

/** Maintains links of open items and items with owed mail so cleanup never scans closed history or unrelated items. */
export function ensureActiveItemLinksTable(db: SyncDatabase, triggersSql: string): void {
  const exists = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'active_item_links'")
      .get()
  )
  if (!exists) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS active_item_links (
          kind TEXT NOT NULL,
          ref TEXT NOT NULL,
          item_uid TEXT NOT NULL,
          PRIMARY KEY (kind, ref, item_uid)
        ) WITHOUT ROWID;
        INSERT OR IGNORE INTO active_item_links(kind, ref, item_uid)
        SELECT l.kind, l.ref, l.item_uid
          FROM (
            SELECT uid FROM items WHERE status NOT IN ('done', 'canceled')
            UNION
            SELECT DISTINCT item_uid AS uid FROM item_events WHERE mail = 'owed'
          ) AS active
          CROSS JOIN item_links AS l ON l.item_uid = active.uid;
        ${ACTIVE_FILE_LINKS_META_SQL}
        ${triggersSql}
      `)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return
  }
  db.exec(`${ACTIVE_FILE_LINKS_META_SQL}\n${triggersSql}`)
}

export function readActiveBotItemCleanupHolds(
  db: SyncDatabase,
  query: BotItemsCleanupHoldsQuery
): BotItemsCleanupHoldsResult {
  const hasTable = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'active_item_links'")
      .get()
  )
  if (!hasTable) {
    return {
      dispatches: [],
      prs: [],
      automations: [],
      heldWorktreePaths: [],
      files: [],
      verified: false
    }
  }
  const dispatches =
    query.dispatches.length > 0
      ? db
          .prepare(
            `SELECT DISTINCT l.ref
               FROM json_each(?) AS target
               CROSS JOIN active_item_links AS l
                 ON l.kind = 'dispatch' AND l.ref = target.value`
          )
          .all(JSON.stringify(query.dispatches))
          .map((row) => String(row.ref))
      : []
  const prs = new Set<string>()
  if (query.prs.length > 0) {
    const prJson = JSON.stringify(query.prs)
    for (const row of db
      .prepare(
        `SELECT DISTINCT l.ref
           FROM json_each(?) AS target
           CROSS JOIN active_item_links AS l INDEXED BY idx_active_item_links_pr_nocase
             ON l.kind = 'pr' AND l.ref = target.value COLLATE NOCASE`
      )
      .all(prJson)) {
      prs.add(String(row.ref))
    }
    // Non-github.com PR/MR links are stored under kind='url'; check exact PK matches too.
    for (const row of db
      .prepare(
        `SELECT DISTINCT l.ref
           FROM json_each(?) AS target
           CROSS JOIN active_item_links AS l
             ON l.kind = 'url' AND l.ref = target.value`
      )
      .all(prJson)) {
      prs.add(String(row.ref))
    }
  }
  const automations =
    query.automations.length > 0
      ? db
          .prepare(
            `SELECT DISTINCT l.ref
               FROM json_each(?) AS target
               CROSS JOIN active_item_links AS l
                 ON l.kind = 'automation' AND l.ref = target.value`
          )
          .all(JSON.stringify(query.automations))
          .map((row) => String(row.ref))
      : []
  const heldWorktreePaths: string[] = []
  if (query.worktreePaths && query.worktreePaths.length > 0) {
    const ancestorKeys = readFileHoldIndex(db)
    if (ancestorKeys.size > 0) {
      for (const worktreePath of query.worktreePaths) {
        const normalized = normalizePathForContainment(worktreePath)
        if (normalized && ancestorKeys.has(normalized)) {
          heldWorktreePaths.push(worktreePath)
        }
      }
    }
  }
  const files = query.includeFiles
    ? db
        .prepare(`SELECT DISTINCT ref FROM active_item_links WHERE kind = 'file'`)
        .all()
        .map((row) => String(row.ref))
    : []
  const sessionIds = query.sessionIds?.length
    ? db
        .prepare(`WITH RECURSIVE owners(id) AS (
        SELECT MIN(owner_bot_id) FROM items
        UNION ALL SELECT (SELECT MIN(owner_bot_id) FROM items WHERE owner_bot_id > owners.id)
          FROM owners WHERE id IS NOT NULL
      ), sessions(id, ref) AS (
        SELECT value, value FROM json_each(?1)
        UNION ALL SELECT value, 'orca_session_id:' || value FROM json_each(?1)
      )
      SELECT sessions.id
        FROM owners CROSS JOIN items i ON i.owner_bot_id = owners.id
        JOIN sessions ON sessions.ref = i.chat_id
        WHERE i.status IN ('planned', 'working', 'waiting', 'needs_you')
      UNION SELECT sessions.id FROM sessions CROSS JOIN active_item_links l
        ON l.kind = 'url' AND l.ref = sessions.ref`)
        .all(JSON.stringify(query.sessionIds))
        .map((row) => String(row.id))
    : undefined
  return {
    dispatches,
    prs: [...prs],
    automations,
    heldWorktreePaths,
    files,
    verified: true,
    ...(sessionIds ? { sessionIds } : {})
  }
}
