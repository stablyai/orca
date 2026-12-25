import { describe, expect, it } from 'vitest'
import { ensureMainBlockingCallSlot } from '../diagnostics/main-blocking-call-slot'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'
import { currentHangBlockingCall } from './hang-blocking-call'

// Later than any real start, so the age is positive without reading the clock.
const NOW = 4_000_000_000_000

describe('currentHangBlockingCall', () => {
  it('redacts a literal the slot cut short', () => {
    ensureMainBlockingCallSlot()
    const sql = `SELECT 1 WHERE name = 'private-${'a'.repeat(400)}'`
    const call = enterSyncCall('state.db', sql)
    expect(currentHangBlockingCall(NOW)?.call).toBe("state.db: SELECT 1 WHERE name = '?'")
    exitSyncCall(call, 'state.db', sql)
  })
})
