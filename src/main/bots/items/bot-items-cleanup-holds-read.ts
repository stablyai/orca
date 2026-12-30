// Strictly indexed cleanup-hold reads from active_item_links (open items and items with owed mail).
import type SyncDatabase from '../../sqlite/sync-database'
import {
  buildHeldFileAncestorKeySet,
  normalizePathForContainment
} from './bot-item-file-path-containment'

export type BotItemsCleanupCheckoutQuery = {
  path: string
  dispatches: readonly string[]
  prs: readonly string[]
  automations: readonly string[]
}

export type BotItemsCleanupCheckoutHolds = {
  dispatches: string[]
  prs: string[]
  automations: string[]
}

export type BotItemsCleanupHoldsQuery = {
  dispatches: readonly string[]
  prs: readonly string[]
  automations: readonly string[]
  /** Candidate worktree paths checked against an invalidated in-worker active file-link containment index. */
  worktreePaths?: readonly string[]
  /** Legacy flag for callers requesting the raw active file-link list directly. */
  includeFiles?: boolean
  /** Per-checkout checks apply explicit item+checkout releases to that checkout only. */
  checkouts?: readonly BotItemsCleanupCheckoutQuery[]
}

export type BotItemsCleanupHoldsResult = {
  dispatches: string[]
  prs: string[]
  automations: string[]
  /** Subset of queried `worktreePaths` that contain at least one active bot-item file link. */
  heldWorktreePaths: string[]
  files: string[]
  /** Release-aware holds per normalized checkout path; present only when checkouts were queried. */
  byCheckout?: Record<string, BotItemsCleanupCheckoutHolds>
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

const ITEM_CLEANUP_HOLD_RELEASES_SQL = `
  CREATE TABLE IF NOT EXISTS item_cleanup_hold_releases (
    item_uid TEXT NOT NULL,
    checkout_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    released_event INTEGER NOT NULL,
    PRIMARY KEY (item_uid, checkout_key, kind, ref)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_item_cleanup_hold_releases_checkout
    ON item_cleanup_hold_releases(checkout_key);

  CREATE TRIGGER IF NOT EXISTS trg_item_cleanup_hold_releases_link_delete
  AFTER DELETE ON item_links
  BEGIN
    DELETE FROM item_cleanup_hold_releases
     WHERE item_uid = OLD.item_uid AND kind = OLD.kind AND ref = OLD.ref;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_item_cleanup_hold_releases_item_reopen
  AFTER UPDATE OF status ON items
  WHEN OLD.status IN ('done', 'canceled') AND NEW.status NOT IN ('done', 'canceled')
  BEGIN
    DELETE FROM item_cleanup_hold_releases WHERE item_uid = NEW.uid;
  END;

  CREATE TRIGGER IF NOT EXISTS trg_item_cleanup_hold_releases_item_delete
  AFTER DELETE ON items
  BEGIN
    DELETE FROM item_cleanup_hold_releases WHERE item_uid = OLD.uid;
  END;
`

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
        ${ITEM_CLEANUP_HOLD_RELEASES_SQL}
      `)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    return
  }
  db.exec(`${ACTIVE_FILE_LINKS_META_SQL}\n${triggersSql}\n${ITEM_CLEANUP_HOLD_RELEASES_SQL}`)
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
  type ActiveRow = { itemUid: string; kind: string; ref: string }
  const dispatchRows: ActiveRow[] =
    query.dispatches.length > 0
      ? db
          .prepare(
            `SELECT DISTINCT l.item_uid, l.kind, l.ref
               FROM json_each(?) AS target
               CROSS JOIN active_item_links AS l
                 ON l.kind = 'dispatch' AND l.ref = target.value`
          )
          .all(JSON.stringify(query.dispatches))
          .map((row) => ({
            itemUid: String(row.item_uid),
            kind: String(row.kind),
            ref: String(row.ref)
          }))
      : []
  const dispatches = [...new Set(dispatchRows.map((row) => row.ref))]
  const prRows: ActiveRow[] = []
  const prs = new Set<string>()
  if (query.prs.length > 0) {
    const prJson = JSON.stringify(query.prs)
    for (const row of db
      .prepare(
        `SELECT DISTINCT l.item_uid, l.kind, l.ref
           FROM json_each(?) AS target
           CROSS JOIN active_item_links AS l INDEXED BY idx_active_item_links_pr_nocase
             ON l.kind = 'pr' AND l.ref = target.value COLLATE NOCASE`
      )
      .all(prJson)) {
      const active = {
        itemUid: String(row.item_uid),
        kind: String(row.kind),
        ref: String(row.ref)
      }
      prRows.push(active)
      prs.add(active.ref)
    }
    // Non-github.com PR/MR links are stored under kind='url'; check exact PK matches too.
    for (const row of db
      .prepare(
        `SELECT DISTINCT l.item_uid, l.kind, l.ref
           FROM json_each(?) AS target
           CROSS JOIN active_item_links AS l
             ON l.kind = 'url' AND l.ref = target.value`
      )
      .all(prJson)) {
      const active = {
        itemUid: String(row.item_uid),
        kind: String(row.kind),
        ref: String(row.ref)
      }
      prRows.push(active)
      prs.add(active.ref)
    }
  }
  const automationRows: ActiveRow[] =
    query.automations.length > 0
      ? db
          .prepare(
            `SELECT DISTINCT l.item_uid, l.kind, l.ref
               FROM json_each(?) AS target
               CROSS JOIN active_item_links AS l
                 ON l.kind = 'automation' AND l.ref = target.value`
          )
          .all(JSON.stringify(query.automations))
          .map((row) => ({
            itemUid: String(row.item_uid),
            kind: String(row.kind),
            ref: String(row.ref)
          }))
      : []
  const automations = [...new Set(automationRows.map((row) => row.ref))]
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
  let byCheckout: Record<string, BotItemsCleanupCheckoutHolds> | undefined
  if (query.checkouts && query.checkouts.length > 0) {
    const targetsByCheckout = new Map<string, BotItemsCleanupCheckoutQuery[]>()
    for (const checkout of query.checkouts) {
      const key = normalizePathForContainment(checkout.path)
      if (!key) {
        continue
      }
      const list = targetsByCheckout.get(key)
      if (list) {
        list.push(checkout)
      } else {
        targetsByCheckout.set(key, [checkout])
      }
    }
    const releaseRows = new Set<string>()
    const hasReleases = Boolean(
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'item_cleanup_hold_releases'"
        )
        .get()
    )
    if (hasReleases && targetsByCheckout.size > 0) {
      for (const row of db
        .prepare(
          `SELECT checkout_key, item_uid, kind, ref FROM item_cleanup_hold_releases
            WHERE checkout_key IN (SELECT value FROM json_each(?))`
        )
        .all(JSON.stringify([...targetsByCheckout.keys()]))) {
        releaseRows.add(
          `${String(row.checkout_key)}\u0000${String(row.item_uid)}\u0000${String(row.kind)}\u0000${String(row.ref)}`
        )
      }
    }
    byCheckout = {}
    for (const [key, entries] of targetsByCheckout) {
      const dispatchTargets = new Set(entries.flatMap((entry) => entry.dispatches))
      const prTargetsLower = new Set(
        entries.flatMap((entry) => entry.prs.map((pr) => pr.toLowerCase()))
      )
      const automationTargets = new Set(entries.flatMap((entry) => entry.automations))
      const released = (row: ActiveRow) =>
        releaseRows.has(`${key}\u0000${row.itemUid}\u0000${row.kind}\u0000${row.ref}`)
      byCheckout[key] = {
        dispatches: [
          ...new Set(
            dispatchRows.flatMap((row) =>
              dispatchTargets.has(row.ref) && !released(row) ? [row.ref] : []
            )
          )
        ],
        prs: [
          ...new Set(
            prRows.flatMap((row) =>
              prTargetsLower.has(row.ref.toLowerCase()) && !released(row) ? [row.ref] : []
            )
          )
        ],
        automations: [
          ...new Set(
            automationRows.flatMap((row) =>
              automationTargets.has(row.ref) && !released(row) ? [row.ref] : []
            )
          )
        ]
      }
    }
  }
  return {
    dispatches,
    prs: [...prs],
    automations,
    heldWorktreePaths,
    files,
    ...(byCheckout ? { byCheckout } : {}),
    verified: true
  }
}
