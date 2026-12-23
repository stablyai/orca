import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { MobileEndpointSupervisor } from '../transport/connection/mobile-endpoint-supervisor'
import {
  FakeLogicalClient,
  FakeRelaySession,
  FakeSession,
  dependencies,
  host,
  relay
} from '../transport/connection/mobile-endpoint-supervisor-test-fakes'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { buildConnectionDiagnosticsReport } from './connection-diagnostics-report'
import type { ConnectionLogEntry } from './connection/connection-log-types'

vi.mock('../host-credentials/pairing-keychain', () => ({
  deletePairingKeychainItem: vi.fn(),
  readPairingKeychainItem: vi.fn(),
  writePairingKeychainItem: vi.fn()
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

beforeEach(() => vi.useFakeTimers({ now: Date.parse('2026-01-02T03:00:00Z') }))
afterEach(() => vi.useRealTimers())

const START = Date.parse('2026-01-02T03:00:00Z')

type LoggedEvent = Pick<ConnectionLogEntry, 'code' | 'path' | 'relayCloseCode'>

const entry = (seconds: number, event: LoggedEvent): ConnectionLogEntry => ({
  id: `entry-${seconds}`,
  ts: START + seconds * 1_000,
  level: 'info',
  message: 'event',
  ...event
})

// The report up to its history, which repeats every logged event.
function summary(entries: ConnectionLogEntry[], nowMs: number): string[] {
  const report = buildConnectionDiagnosticsReport({
    hostName: 'Desk',
    endpoint: 'ws://192.0.2.1:1',
    state: 'connected',
    reconnectAttempts: 0,
    lastConnectedAt: null,
    platform: 'ios',
    appVersion: '1.0.0',
    entries,
    bridgeProtocolVersion: 1,
    nowMs
  })
  return report.split('\nRecent connection history')[0]!.split('\n')
}

it('lists each drop once with its time, and says so when a connected phone keeps dropping', () => {
  const connected = { code: 'relay-connected', path: 'relay' } as const
  const lines = summary(
    [
      entry(0, connected),
      entry(10, { code: 'relay-session-failed', path: 'relay', relayCloseCode: 4408 }),
      entry(11, { code: 'relay-session-failed', path: 'relay', relayCloseCode: 1006 }),
      entry(12, { code: 'relay-dial-failed', path: 'relay', relayCloseCode: 4404 }),
      entry(1_000, connected),
      // A speed check beside the live Relay connection ends: not a drop.
      entry(1_010, { code: 'direct-connected', path: 'lan' }),
      entry(1_011, { code: 'socket-closed', path: 'lan' }),
      entry(1_020, { code: 'liveness-timeout', path: 'relay' }),
      entry(1_021, { code: 'relay-session-failed', path: 'relay', relayCloseCode: 1006 }),
      entry(1_030, connected),
      entry(1_040, { code: 'relay-session-failed', path: 'relay', relayCloseCode: 1006 }),
      entry(1_050, { code: 'direct-connected', path: 'lan' }),
      entry(1_060, { code: 'socket-closed', path: 'lan' }),
      entry(1_070, connected)
    ],
    START + 1_100_000
  )
  const first = lines.findIndex((line) => line.startsWith('Recent drops'))
  expect(lines.slice(first, first + 5)).toEqual([
    'Recent drops: 3 in the last 10 minutes, 4 in this log (Relay: only while the app was open)',
    '- 2026-01-02T03:00:10.000Z relay relay-session-failed 4408',
    '- 2026-01-02T03:17:00.000Z relay liveness-timeout',
    '- 2026-01-02T03:17:20.000Z relay relay-session-failed 1006',
    '- 2026-01-02T03:17:40.000Z lan socket-closed'
  ])
  expect(lines).toContain(
    'Likely cause: Connected now, but the connection dropped 3 times in the last 10 minutes.'
  )
})

it('counts no drop as recent whose time is still ahead after the clock was set back', () => {
  const entries = [0, 10, 20].flatMap((at) => [
    entry(at, { code: 'relay-connected', path: 'relay' }),
    entry(at + 5, { code: 'relay-session-failed', path: 'relay', relayCloseCode: 1006 })
  ])
  const lines = summary(entries, START - 3_600_000)
  expect(lines).toContain(
    'Recent drops: 0 in the last 10 minutes, 3 in this log (Relay: only while the app was open)'
  )
  expect(lines.join()).not.toContain('Connected now, but')
})

it('lists a Wi-Fi drop right after the phone switched over from Relay', async () => {
  const reply: RpcResponse = { id: '1', ok: true, result: {}, _meta: { runtimeId: 'runtime-1' } }
  const answerAfter = (session: FakeSession, ms: number) =>
    session.sendRequest.mockImplementation(
      // ast-grep-ignore: test-no-real-time-wait -- models path latency; runs under fake timers
      () => new Promise((resolve) => setTimeout(() => resolve(reply), ms))
    )
  const logical = new FakeLogicalClient('connected', 'relay')
  answerAfter(logical, 80)
  const log = [entry(0, { code: 'relay-connected', path: 'relay' })]
  const supervisor = new MobileEndpointSupervisor(
    logical,
    host.id,
    relay,
    dependencies({
      onLog: (logged) => log.push(logged),
      openDirect: () => {
        log.push(entry(1, { code: 'direct-connected', path: 'lan' }))
        const session = new FakeSession('connected')
        answerAfter(session, 5)
        return session
      }
    })
  )
  try {
    await supervisor.start()
    await vi.advanceTimersByTimeAsync(27_000)
    expect(logical.getActivePath()).toBe('lan')
  } finally {
    supervisor.stop()
  }
  log.push(entry(30, { code: 'socket-closed', path: 'lan' }))
  expect(summary(log, START + 31_000)).toContain('- 2026-01-02T03:00:30.000Z lan socket-closed')
})

it.each([
  ['open', true, 1],
  ['in the background', false, 0]
])('counts a Relay close while the app is %s as the report says', async (_name, open, drops) => {
  const logical = new FakeLogicalClient('disconnected', 'relay')
  const log: ConnectionLogEntry[] = []
  const supervisor = new MobileEndpointSupervisor(
    logical,
    host.id,
    relay,
    dependencies({
      onLog: (logged) => log.push(logged),
      openRelay: () => new FakeRelaySession('connected', new RelayOuterError(1006)),
      directUnavailable: true
    })
  )
  await supervisor.start()
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(log.map(({ code }) => code)).toContain('relay-connected')
    supervisor.setForeground(open)
    await vi.advanceTimersByTimeAsync(5_000)
    logical.publishState('disconnected')
    await vi.advanceTimersByTimeAsync(0)
  } finally {
    supervisor.stop()
  }
  expect(summary(log, Date.now())).toContain(
    `Recent drops: ${drops} in the last 10 minutes, ${drops} in this log (Relay: only while the app was open)`
  )
})
