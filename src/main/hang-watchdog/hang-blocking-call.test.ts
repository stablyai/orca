import { describe, expect, it } from 'vitest'
import { ensureMainBlockingCallSlot } from '../diagnostics/main-blocking-call-slot'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'
import { currentHangBlockingCall } from './hang-blocking-call'

describe('currentHangBlockingCall', () => {
  it('names the outermost call main is inside, redacted, and nothing once it returns', () => {
    ensureMainBlockingCallSlot()
    const path = '/Users/someone/Library/Application Support/orca/agent-session-domain.db'
    const outer = enterSyncCall('fs.openSync', path)
    const inner = enterSyncCall('state.db', "SELECT * FROM t WHERE id = 'secret'")
    // Later than any real start, so the age is positive without reading the clock.
    const now = 4_000_000_000_000

    const during = currentHangBlockingCall(now)
    expect(during?.call).toBe('fs.openSync: orca/agent-session-domain.db')
    expect(during?.ageMs).toBeGreaterThan(0)

    exitSyncCall(inner, 'state.db', "SELECT * FROM t WHERE id = 'secret'")
    expect(currentHangBlockingCall(now)?.call).toBe('fs.openSync: orca/agent-session-domain.db')
    exitSyncCall(outer, 'fs.openSync', path)
    expect(currentHangBlockingCall(now)).toBeNull()

    const statement = enterSyncCall('state.db', "SELECT * FROM t WHERE id = 'secret'")
    expect(currentHangBlockingCall(now)?.call).toBe("state.db: SELECT * FROM t WHERE id = '?'")
    exitSyncCall(statement, 'state.db', "SELECT * FROM t WHERE id = 'secret'")
  })
})
