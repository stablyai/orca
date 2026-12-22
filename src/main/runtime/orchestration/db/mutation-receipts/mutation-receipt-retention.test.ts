import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { ensureMutationReceiptCapacity } from './mutation-receipt-capacity'
import { describeMutationRequestState } from '../../../../../shared/orchestration/orchestration-mutation-request'

describe('mutation receipt ledger retention metadata', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports zero pruned receipts on a fresh ledger and explains absent unambiguously', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-retention-'))
    tempDirs.push(dir)
    const db = new OrchestrationDb(join(dir, 'orchestration.db'))
    try {
      const retention = db.getMutationReceiptLedgerRetention()
      expect(retention.prunedCount).toBe(0)
      expect(retention.lastPrunedAt).toBeNull()
      expect(retention.maxAgeDays).toBe(30)
      expect(retention.maxRows).toBe(10_000)

      const message = describeMutationRequestState({
        requestId: '11111111-1111-4111-8111-111111111111',
        state: 'absent',
        ledgerRetention: retention
      })
      expect(message).toContain('pruned_count=0')
      expect(message).toContain('never recorded under this caller identity')
    } finally {
      db.close()
    }
  })

  it('tracks pruned receipts when aged completed rows are evicted while preserving active rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-retention-'))
    tempDirs.push(dir)
    const db = new OrchestrationDb(join(dir, 'orchestration.db'))
    try {
      const caller = db.getOrCreateLocalMutationCallerFingerprint()
      const agedId = '22222222-2222-4222-8222-222222222222'
      const activeId = '33333333-3333-4333-8333-333333333333'

      db.beginMutationReceipt({
        callerFingerprint: caller,
        requestId: agedId,
        method: 'orchestration.workerStart',
        payloadHash: 'hash-aged'
      })
      db.completeMutationReceipt({
        callerFingerprint: caller,
        requestId: agedId,
        method: 'orchestration.workerStart',
        payloadHash: 'hash-aged',
        receipt: JSON.stringify({ dispatchId: 'disp_aged' })
      })
      db.db
        .prepare("UPDATE mutation_receipts SET updated_at = datetime('now', '-31 days') WHERE request_id = ?")
        .run(agedId)

      db.beginMutationReceipt({
        callerFingerprint: caller,
        requestId: activeId,
        method: 'orchestration.workerStart',
        payloadHash: 'hash-active'
      })

      ensureMutationReceiptCapacity(db.db)

      const retention = db.getMutationReceiptLedgerRetention()
      expect(retention.prunedCount).toBe(1)
      expect(retention.lastPrunedAt).not.toBeNull()

      // Negative control: aged completed row was evicted, active pending row stays intact.
      expect(db.getMutationReceipt(caller, agedId)).toBeUndefined()
      expect(db.getMutationReceipt(caller, activeId)?.state).toBe('pending')

      const message = describeMutationRequestState({
        requestId: agedId,
        state: 'absent',
        ledgerRetention: retention
      })
      expect(message).toContain('has pruned 1 completed receipt(s)')
      expect(message).toContain('does not distinguish')
    } finally {
      db.close()
    }
  })
})
