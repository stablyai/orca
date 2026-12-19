import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'

function readLedgerCount(db: OrchestrationDb): number | undefined {
  const row: unknown = db.db
    .prepare('SELECT receipt_count FROM mutation_receipt_ledger WHERE singleton = 1')
    .get()
  if (
    typeof row === 'object' &&
    row !== null &&
    'receipt_count' in row &&
    typeof row.receipt_count === 'number'
  ) {
    return row.receipt_count
  }
  return undefined
}

describe('mutation receipt ledger self-healing', () => {
  let directory: string | undefined
  let db: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    db = undefined
    if (directory) {
      rmSync(directory, { recursive: true, force: true })
      directory = undefined
    }
  })

  it('restores missing ledger singleton row on reopen even at latest schema version', () => {
    directory = mkdtempSync(join(tmpdir(), 'orca-mutation-ledger-'))
    const dbPath = join(directory, 'orchestration.db')
    db = new OrchestrationDb(dbPath)
    const callerFingerprint = db.getOrCreateLocalMutationCallerFingerprint()

    db.beginMutationReceipt({
      callerFingerprint,
      requestId: 'req-1',
      method: 'orchestration.send',
      payloadHash: 'hash-1'
    })
    expect(readLedgerCount(db)).toBe(1)

    db.db.prepare('DELETE FROM mutation_receipt_ledger').run()
    expect(readLedgerCount(db)).toBeUndefined()
    db.close()

    db = new OrchestrationDb(dbPath)
    expect(readLedgerCount(db)).toBe(1)

    db.beginMutationReceipt({
      callerFingerprint,
      requestId: 'req-2',
      method: 'orchestration.send',
      payloadHash: 'hash-2'
    })
    expect(readLedgerCount(db)).toBe(2)
  })

  it('re-seeds missing ledger singleton row inline during runtime mutations', () => {
    directory = mkdtempSync(join(tmpdir(), 'orca-mutation-ledger-'))
    db = new OrchestrationDb(join(directory, 'orchestration.db'))
    const callerFingerprint = db.getOrCreateLocalMutationCallerFingerprint()

    db.beginMutationReceipt({
      callerFingerprint,
      requestId: 'req-1',
      method: 'orchestration.send',
      payloadHash: 'hash-1'
    })
    db.db.prepare('DELETE FROM mutation_receipt_ledger').run()
    expect(readLedgerCount(db)).toBeUndefined()

    db.beginMutationReceipt({
      callerFingerprint,
      requestId: 'req-2',
      method: 'orchestration.send',
      payloadHash: 'hash-2'
    })
    expect(readLedgerCount(db)).toBe(2)
  })
})
