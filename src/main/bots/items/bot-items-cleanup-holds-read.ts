// Strictly indexed cleanup-hold reads from active_item_links (open items and items with owed mail).
import { resolve } from 'node:path'
import type SyncDatabase from '../../sqlite/sync-database'
import {
  buildHeldFileAncestorKeySet,
  normalizePathForContainment
} from './bot-item-file-path-containment'
import { isRelativeFileLinkRef } from './bot-items-rows'

/** Every path a bot's folder goes by. */
export type BotItemsBotFolders = { botId: string; folders: readonly string[] }

export type BotItemsCleanupHoldsQuery = {
  dispatches: readonly string[]
  prs: readonly string[]
  automations: readonly string[]
  /** Candidate worktree paths checked against an invalidated in-worker active file-link containment index. */
  worktreePaths?: readonly string[]
  /** The folders each bot's relative file links are read from. */
  botFolders?: readonly BotItemsBotFolders[]
  /** Legacy flag for callers requesting the raw active file-link list directly. */
  includeFiles?: boolean
}

export type BotItemsCleanupHoldsResult = {
  dispatches: string[]
  /** Subset of `dispatches` linked to an item that still owes mail. */
  owedMailDispatches: string[]
  prs: string[]
  automations: string[]
  /** Subset of queried `worktreePaths` that contain at least one active bot-item file link. */
  heldWorktreePaths: string[]
  files: string[]
  verified: boolean
}

type CachedFileHoldIndex = { foldersKey: string; ancestorKeys: ReadonlySet<string> } & (
  | { mode: 'generation'; generation: number }
  | { mode: 'fallback'; dataVersion: number; totalChanges: number }
)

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

/** Active file links as full paths: a relative one is under the folder of its item's bot. */
function readActiveFilePaths(
  db: SyncDatabase,
  botFolders: readonly BotItemsBotFolders[]
): string[] {
  const foldersByBotId = new Map(botFolders.map(({ botId, folders }) => [botId, folders]))
  return db
    .prepare(
      `SELECT DISTINCT i.owner_bot_id, l.ref
         FROM active_item_links AS l
         LEFT JOIN items AS i ON i.uid = l.item_uid
        WHERE l.kind = 'file'`
    )
    .all()
    .flatMap((row) => {
      const ref = String(row.ref)
      const folders = isRelativeFileLinkRef(ref)
        ? foldersByBotId.get(String(row.owner_bot_id))
        : undefined
      return folders ? folders.map((folder) => resolve(folder, ref)) : [ref]
    })
}

function readFileHoldIndex(
  db: SyncDatabase,
  botFolders: readonly BotItemsBotFolders[]
): ReadonlySet<string> {
  const foldersKey = JSON.stringify(botFolders)
  const generation = readActiveFileLinksGeneration(db)
  const held = fileHoldIndexByDb.get(db)
  const cached = held?.foldersKey === foldersKey ? held : undefined
  if (generation !== null) {
    if (cached?.mode === 'generation' && cached.generation === generation) {
      return cached.ancestorKeys
    }
    const ancestorKeys = buildHeldFileAncestorKeySet(readActiveFilePaths(db, botFolders))
    fileHoldIndexByDb.set(db, { mode: 'generation', foldersKey, generation, ancestorKeys })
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
  const ancestorKeys = buildHeldFileAncestorKeySet(readActiveFilePaths(db, botFolders))
  fileHoldIndexByDb.set(db, {
    mode: 'fallback',
    foldersKey,
    dataVersion,
    totalChanges,
    ancestorKeys
  })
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
      owedMailDispatches: [],
      prs: [],
      automations: [],
      heldWorktreePaths: [],
      files: [],
      verified: false
    }
  }
  const dispatchRows =
    query.dispatches.length > 0
      ? db
          .prepare(
            `SELECT l.ref,
                    MAX(EXISTS (SELECT 1 FROM item_events AS e
                                 WHERE e.item_uid = l.item_uid AND e.mail = 'owed')) AS owed
               FROM json_each(?) AS target
               CROSS JOIN active_item_links AS l
                 ON l.kind = 'dispatch' AND l.ref = target.value
              GROUP BY l.ref`
          )
          .all(JSON.stringify(query.dispatches))
      : []
  const dispatches = dispatchRows.map((row) => String(row.ref))
  const owedMailDispatches = dispatchRows.filter((row) => row.owed).map((row) => String(row.ref))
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
    const ancestorKeys = readFileHoldIndex(db, query.botFolders ?? [])
    if (ancestorKeys.size > 0) {
      for (const worktreePath of query.worktreePaths) {
        const normalized = normalizePathForContainment(worktreePath)
        if (normalized && ancestorKeys.has(normalized)) {
          heldWorktreePaths.push(worktreePath)
        }
      }
    }
  }
  const files = query.includeFiles ? readActiveFilePaths(db, query.botFolders ?? []) : []
  return {
    dispatches,
    owedMailDispatches,
    prs: [...prs],
    automations,
    heldWorktreePaths,
    files,
    verified: true
  }
}
