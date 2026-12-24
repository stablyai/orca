import { describe, expect, it } from 'vitest'
import { lastSeen } from './last-seen'

const OLD = '2026-01-01T00:00:00.000Z'
const NEW = '2026-01-02T00:00:00.000Z'

describe('when a computer was last seen', () => {
  it('counts an open app only for a computer that runs no agents', () => {
    const app = { runAgents: false, lastSeenAt: null, lastConnectedAt: NEW }
    expect(lastSeen(app)).toBe(NEW)
    expect(lastSeen({ ...app, lastSeenAt: OLD })).toBe(NEW)
    expect(lastSeen({ ...app, lastSeenAt: NEW, lastConnectedAt: OLD })).toBe(NEW)
    // Its engine may have died while the app stayed open.
    expect(lastSeen({ runAgents: true, lastSeenAt: OLD, lastConnectedAt: NEW })).toBe(OLD)
  })
})
