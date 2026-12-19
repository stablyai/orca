import type Database from '../../../../sqlite/sync-database'
import { OrchestrationError } from '../../orchestration-error'

export const MUTATION_RECEIPT_MAX_ROWS = 10_000
const MUTATION_RECEIPT_MAX_AGE_DAYS = 30
const MUTATION_RECEIPT_PRUNE_BATCH_SIZE = 64

const MUTATION_RECEIPT_LEDGER_SCHEMA_SQL = `
  CREATE INDEX IF NOT EXISTS idx_mutation_receipts_completed_updated
    ON mutation_receipts(updated_at) WHERE state = 'completed';

  CREATE TABLE IF NOT EXISTS mutation_receipt_ledger (
    singleton     INTEGER PRIMARY KEY CHECK(singleton = 1),
    receipt_count INTEGER NOT NULL CHECK(receipt_count >= 0)
  );

  CREATE TRIGGER IF NOT EXISTS mutation_receipts_count_insert
  AFTER INSERT ON mutation_receipts
  BEGIN
    UPDATE mutation_receipt_ledger
    SET receipt_count = receipt_count + 1
    WHERE singleton = 1;
  END;

  CREATE TRIGGER IF NOT EXISTS mutation_receipts_count_delete
  AFTER DELETE ON mutation_receipts
  BEGIN
    UPDATE mutation_receipt_ledger
    SET receipt_count = receipt_count - 1
    WHERE singleton = 1;
  END;
`

/** Idempotent DDL and singleton backfill run on every DB open to heal already-migrated DBs. */
export const MUTATION_RECEIPT_LEDGER_ENSURE_SQL = `
  ${MUTATION_RECEIPT_LEDGER_SCHEMA_SQL}

  INSERT OR IGNORE INTO mutation_receipt_ledger (singleton, receipt_count)
  SELECT 1, (SELECT COUNT(*) FROM mutation_receipts)
  WHERE NOT EXISTS (SELECT 1 FROM mutation_receipt_ledger WHERE singleton = 1);
`

export function migrateMutationReceiptCapacity(db: Database.Database): void {
  // Triggers preserve exact counts across concurrent connections and older binaries.
  db.exec(`
    ${MUTATION_RECEIPT_LEDGER_SCHEMA_SQL}

    INSERT INTO mutation_receipt_ledger (singleton, receipt_count)
    SELECT 1, COUNT(*) FROM mutation_receipts
    -- SQLite needs a WHERE to disambiguate SELECT UPSERT syntax.
    WHERE true
    ON CONFLICT(singleton) DO UPDATE SET receipt_count = excluded.receipt_count;
  `)
}

function isReceiptCountRow(value: unknown): value is { receipt_count: number } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'receipt_count' in value &&
    typeof value.receipt_count === 'number'
  )
}

function receiptCount(db: Database.Database): number {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const row: unknown = db
      .prepare('SELECT receipt_count FROM mutation_receipt_ledger WHERE singleton = 1')
      .get()
    if (isReceiptCountRow(row)) {
      return row.receipt_count
    }
    if (attempt === 0) {
      migrateMutationReceiptCapacity(db)
    }
  }
  throw new Error('Mutation receipt ledger metadata is missing.')
}

export function ensureMutationReceiptCapacity(db: Database.Database): void {
  db.prepare(
    `DELETE FROM mutation_receipts
     WHERE state = 'completed'
       AND updated_at < datetime('now', ?)`
  ).run(`-${MUTATION_RECEIPT_MAX_AGE_DAYS} days`)

  let count = receiptCount(db)
  if (count >= MUTATION_RECEIPT_MAX_ROWS) {
    const deleted = db
      .prepare(
        `DELETE FROM mutation_receipts
         WHERE rowid IN (
           SELECT rowid FROM mutation_receipts
           WHERE state = 'completed'
           ORDER BY updated_at ASC, rowid ASC
           LIMIT ?
         )`
      )
      .run(count - MUTATION_RECEIPT_MAX_ROWS + MUTATION_RECEIPT_PRUNE_BATCH_SIZE)
    count -= Number(deleted.changes)
  }

  if (count >= MUTATION_RECEIPT_MAX_ROWS) {
    throw new OrchestrationError(
      'mutation_ledger_full',
      'The durable mutation ledger is full of unresolved operations. Resolve or inspect them before starting another mutation.'
    )
  }
}
