import { expect, it } from 'vitest'
import {
  createConnectionLogStore,
  mergeConnectionHistory
} from './connection/connection-log-buffer'
import type { ConnectionLogEntry } from './connection/connection-log-types'
import { verificationProbeLog } from './connection/direct-connection-log'
import { buildConnectionDiagnosticsReport } from './connection-diagnostics-report'
import { describeRecentDrops } from './connection-recent-drops'

const noon = Date.parse('2026-01-01T12:00:00Z')
const now = noon + 120_000

function event(seconds: number, code: ConnectionLogEntry['code']): ConnectionLogEntry {
  return {
    id: String(seconds),
    ts: noon + seconds * 1000,
    level: code === 'direct-connected' ? 'success' : 'warn',
    message: 'LAN',
    path: 'lan',
    code
  }
}

const twoDrops = [
  event(0, 'direct-connected'),
  event(1, 'socket-closed'),
  event(2, 'direct-connected'),
  event(3, 'socket-closed')
]

it('keeps a connection before its close across a clock reset and log hydration', async () => {
  const store = createConnectionLogStore(200, {
    load: async () => [...twoDrops, event(300, 'direct-connected')],
    save: async () => {}
  })
  store.append('host', event(60, 'socket-closed'))
  await store.hydrate('host')
  const appEntries = [event(90, 'app-resumed')]
  const report = (count: number) =>
    buildConnectionDiagnosticsReport({
      entries: mergeConnectionHistory(store.get('host').slice(0, count), appEntries),
      hostName: 'Desktop',
      endpoint: 'ws://192.168.1.2',
      state: 'connected',
      reconnectAttempts: 0,
      lastConnectedAt: null,
      platform: 'ios',
      appVersion: '1',
      bridgeProtocolVersion: 1,
      nowMs: now
    })
  expect(report(5)).toContain('Recent drops: 2')
  expect(report(5)).not.toContain('Connected now, but')
  expect(report(6)).toContain('Connected now, but the connection dropped 3 times')
})

it('only counts the active LAN close even when a verification socket failed identically', () => {
  const store = createConnectionLogStore()
  const log = (entry: ConnectionLogEntry) => store.append('host', entry)
  twoDrops.forEach(log)
  log(event(4, 'direct-connected'))
  verificationProbeLog(log)(event(5, 'socket-closed'))
  expect(describeRecentDrops(store.get('host'), now).unstableCount).toBeNull()
  log(event(6, 'socket-closed'))
  const drops = describeRecentDrops(store.get('host'), now)
  expect(drops.unstableCount).toBe(3)
  expect(drops.lines.at(-1)).toContain('12:00:06.000Z lan socket-closed')
})
