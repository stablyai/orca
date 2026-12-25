import { expect, it } from 'vitest'
import type { SessionInfo } from '../protocol/daemon-session-info'
import { listSessionInventoryReply } from './daemon-session-inventory-reply'

it('preserves the targeted empty inventory and untargeted acknowledged reply shapes', () => {
  const row: SessionInfo = {
    sessionId: 'fixture',
    state: 'running',
    shellState: 'ready',
    isAlive: true,
    cwd: null,
    pid: null,
    rows: 24,
    cols: 80,
    createdAt: 0
  }
  const options = {
    host: {
      listSessions: (ids?: readonly string[]) =>
        ids === undefined || ids.includes('fixture') ? [row] : []
    },
    relays: { sessionCounts: () => ({ liveRelays: 2, runningRelays: 1, outstandingRelays: 1 }) }
  }
  expect(listSessionInventoryReply(options, [], undefined)).toEqual({ sessions: [] })
  expect(listSessionInventoryReply(options, undefined, 'fixture-watch')).toEqual({
    sessions: [row],
    exitWatchId: 'fixture-watch',
    liveRelays: 2,
    runningRelays: 1,
    outstandingRelays: 1
  })
})
