import { describe, expect, it } from 'vitest'
import { ensureMainBlockingCallSlot } from '../diagnostics/main-blocking-call-slot'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'
import { currentHangBlockingCall } from './hang-blocking-call'

// Later than any real start, so the age is positive without reading the clock.
const NOW = 4_000_000_000_000

describe('currentHangBlockingCall', () => {
  it('names the innermost call main is inside, redacted, then its caller, then nothing', () => {
    ensureMainBlockingCallSlot()
    const path = '/Users/someone/Library/Application Support/orca/agent-session-domain.db'
    const sql = "SELECT * FROM t WHERE id = 'secret'"
    const outer = enterSyncCall('fs.openSync', path)
    const inner = enterSyncCall('state.db', sql)

    const during = currentHangBlockingCall(NOW)
    expect(during?.call).toBe("state.db: SELECT * FROM t WHERE id = '?'")
    expect(during?.ageMs).toBeGreaterThan(0)

    exitSyncCall(inner, 'state.db', sql)
    expect(currentHangBlockingCall(NOW)?.call).toBe('fs.openSync: agent-session-domain.db')
    exitSyncCall(outer, 'fs.openSync', path)
    expect(currentHangBlockingCall(NOW)).toBeNull()
  })

  it('redacts a literal the slot cut short', () => {
    ensureMainBlockingCallSlot()
    const sql = `SELECT 1 WHERE name = 'private-${'a'.repeat(400)}'`
    const call = enterSyncCall('state.db', sql)
    expect(currentHangBlockingCall(NOW)?.call).toBe("state.db: SELECT 1 WHERE name = '?'")
    exitSyncCall(call, 'state.db', sql)
  })
})
