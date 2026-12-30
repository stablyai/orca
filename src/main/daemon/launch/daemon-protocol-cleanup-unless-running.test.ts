// A stale daemon that refuses idle retirement only because its old code never settled ended agents
// is stopped, but never while a terminal or agent still runs in it (#57828).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRelayInfo } from '../protocol/daemon-provider-relay-protocol'
import type { ListSessionsResult } from '../protocol/daemon-rpc-contract'

const daemon = vi.hoisted(() => ({
  pid: 4242,
  startedAtMs: 1_000,
  launchNonce: 'nonce-a',
  listed: null as unknown,
  relays: null as unknown,
  requests: [] as string[],
  alive: true,
  identified: true,
  exitsOnShutdown: true,
  /** Work another app starts right after the daemon refused to retire. */
  startsAfterRefusal: false,
  dropsOnRetire: false,
  disconnects: 0
}))

vi.mock('../transport/client/daemon-client', () => ({
  DaemonClient: class {
    async ensureConnected(): Promise<void> {}
    isConnected(): boolean {
      return true
    }
    getDaemonIdentity() {
      return daemon.identified
        ? { pid: daemon.pid, startedAtMs: daemon.startedAtMs, launchNonce: daemon.launchNonce }
        : null
    }
    constructor(readonly options: { socketPath: string; protocolVersion: number }) {}
    get socketPath(): string {
      return this.options.socketPath
    }
    get protocolVersion(): number {
      return this.options.protocolVersion
    }
    async request(type: string, payload?: { relayId?: string }): Promise<unknown> {
      daemon.requests.push(type)
      if (type === 'listSessions' && daemon.listed instanceof Error) {
        throw daemon.listed
      }
      if (type === 'listSessions') {
        return daemon.listed
      }
      if (type === 'relayList') {
        if (daemon.relays instanceof Error) {
          throw daemon.relays
        }
        return { relays: daemon.relays }
      }
      if (type === 'relayClose') {
        return { closed: closeRelay(payload?.relayId) }
      }
      if (type === 'shutdownIfIdle') {
        return { retiring: retireIfIdle() }
      }
      if (type === 'shutdown') {
        beginExit()
      }
      return {}
    }
    disconnect(): void {
      daemon.disconnects += 1
    }
  }
}))
function beginExit(): void {
  daemon.alive = !daemon.exitsOnShutdown
  exit.shutdownAt = Date.now()
}

/** As the daemon does: a relay whose process tree was never proved gone stays held. */
function closeRelay(relayId: string | undefined): boolean {
  const relays = daemon.relays as ProviderRelayInfo[]
  const kept = relays.filter((relay) => relay.relayId !== relayId || relay.treeCloseUnproven)
  daemon.relays = kept
  daemon.listed = { ...(daemon.listed as ListSessionsResult), liveRelays: kept.length }
  return kept.length < relays.length
}

/** As the daemon does: it retires only while it holds no terminal and no relay, ended or not. */
function retireIfIdle(): boolean {
  if (daemon.dropsOnRetire) {
    beginExit()
    throw new DaemonConnectionLostError('Daemon connection lost during shutdownIfIdle')
  }
  const listed = daemon.listed as ListSessionsResult
  if (listed.sessions.length === 0 && !listed.liveRelays) {
    beginExit()
    return true
  }
  if (daemon.startsAfterRefusal) {
    listing({ alivePtys: 1, liveRelays: 0, runningRelays: 0 })
  }
  return false
}

// After a shutdown that did not finish, the self-shutdown wait ends with one probe at its deadline;
// any later probe is the stale-daemon stop's re-probe, answered from `reprobes` when set.
const exit = vi.hoisted(() => ({
  shutdownAt: Number.POSITIVE_INFINITY,
  lateProbes: 0,
  reprobes: [] as string[]
}))
vi.mock('../endpoint/publication/daemon-endpoint-probe', () => ({
  endpointIsProvenDead: (outcome: string) => outcome === 'refused' || outcome === 'missing',
  probeSocketConnect: async () => {
    if (Date.now() >= exit.shutdownAt + 5_000 && ++exit.lateProbes > 1 && exit.reprobes.length) {
      return exit.reprobes.shift()
    }
    return daemon.alive ? 'connected' : 'missing'
  }
}))

import { cleanupDaemonForProtocol, DaemonShutdownExitTimeoutError } from './daemon-protocol-cleanup'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { getDaemonSocketPath } from './daemon-spawner'
import { DaemonConnectionLostError } from '../protocol/daemon-errors'
import { DaemonClient } from '../transport/client/daemon-client'
import { stopStaleDaemonRunningNothing } from './daemon-stale-ended-agents-stop'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'

const incumbent = { pid: 4242, startedAtMs: 1_000, launchNonce: 'nonce-a' }

const stop = () =>
  cleanupDaemonForProtocol('/nonexistent-runtime', PROTOCOL_VERSION, 4242, { unlessRunning: true })

const RETIRED = ['listSessions', 'relayList', 'relayClose', 'shutdownIfIdle']
/** Its relay can't be closed, so it refuses twice, is checked again, and only then shut down. */
const REFUSED = [
  'listSessions',
  'relayList',
  'shutdownIfIdle',
  'shutdownIfIdle',
  'listSessions',
  'relayList'
]

/** An ended agent whose five lines were all collected, unless overridden. */
function endedRelay(overrides: Partial<ProviderRelayInfo> = {}): ProviderRelayInfo {
  return {
    relayId: 'r-1',
    chatKey: 'chat-1',
    agent: 'claude',
    pid: 99,
    spawnedAtMs: 0,
    attached: false,
    exit: { code: 0, signal: null },
    nextSeq: 6,
    ackedSeq: 5,
    pendingCount: 0,
    outputEnded: true,
    ...overrides
  }
}

function listing(result: Partial<ListSessionsResult> & { alivePtys?: number }): void {
  const ptys = Array.from({ length: result.alivePtys ?? 0 }, () => ({ isAlive: true }))
  daemon.listed = {
    sessions: ptys,
    liveRelays: result.liveRelays,
    runningRelays: result.runningRelays
  }
  daemon.relays = Array.from({ length: Math.max(result.liveRelays ?? 0, 0) }, (_, index) =>
    endedRelay({ relayId: `r-${index + 1}` })
  )
}

/** One ended agent whose process tree the daemon never proved gone (#57828). */
function listingStuckRelay(): void {
  listing({ liveRelays: 1, runningRelays: 0 })
  daemon.relays = [endedRelay({ treeCloseUnproven: true })]
}

const POLL_STEP_MS = 50

/**
 * Moves the fake clock on in poll-sized steps until `work` settles, letting real pid-file reads
 * finish in between. A fixed distance would leave `work` waiting for good when a read is slow.
 */
async function settle<T>(work: Promise<T>): Promise<T> {
  let settled = false
  const done = (): void => {
    settled = true
  }
  void work.then(done, done)
  while (!settled) {
    for (let turn = 0; turn < 5; turn++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    await vi.advanceTimersByTimeAsync(POLL_STEP_MS)
  }
  return work
}

const useFakeClock = () =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })

beforeEach(() => {
  // The daemon's pid is made up: never ask this machine about it.
  vi.spyOn(process, 'kill').mockImplementation(() => {
    if (!daemon.alive) {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
    }
    return true
  })
  daemon.requests = []
  daemon.alive = true
  daemon.identified = true
  daemon.startedAtMs = incumbent.startedAtMs
  daemon.launchNonce = incumbent.launchNonce
  daemon.exitsOnShutdown = true
  daemon.startsAfterRefusal = false
  daemon.dropsOnRetire = false
  daemon.disconnects = 0
  exit.shutdownAt = Number.POSITIVE_INFINITY
  exit.lateProbes = 0
  exit.reprobes = []
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('closes ended agents and lets the daemon retire by itself, never sending shutdown', async () => {
  listing({ liveRelays: 2, runningRelays: 0 })
  expect(await stop()).toMatchObject({
    cleaned: true,
    killedCount: 0,
    killedRelayCount: 0,
    endedRelayCount: 2
  })
  expect(daemon.requests).toEqual([
    'listSessions',
    'relayList',
    'relayClose',
    'relayClose',
    'shutdownIfIdle'
  ])
})

it('shuts down a daemon that refuses to retire over an agent it can never close', async () => {
  listingStuckRelay()
  expect(await stop()).toMatchObject({ cleaned: true, killedCount: 0, endedRelayCount: 1 })
  expect(daemon.requests).toEqual([...REFUSED, 'shutdown'])
})

it('keeps a daemon that got new work while it was asked to retire', async () => {
  listingStuckRelay()
  daemon.startsAfterRefusal = true
  expect(await stop()).toEqual({ cleaned: false, killedCount: 0 })
  expect(daemon.requests).not.toContain('shutdown')
  expect(daemon.alive).toBe(true)
})

it('counts a daemon that exited without answering the retirement as stopped', async () => {
  listing({ liveRelays: 1, runningRelays: 0 })
  daemon.dropsOnRetire = true
  expect(await stop()).toMatchObject({ cleaned: true, endedRelayCount: 1 })
  expect(daemon.requests).toEqual(RETIRED)
})

it("asks over the app's open connection, and leaves it open when the daemon is busy", async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const adoption = new DaemonClient({
    socketPath: getDaemonSocketPath('/nonexistent-runtime', PROTOCOL_VERSION),
    tokenPath: '/nonexistent-runtime/token',
    protocolVersion: PROTOCOL_VERSION
  })
  const request = vi.spyOn(adoption, 'request')
  const stopOverAdoption = () =>
    stopStaleDaemonRunningNothing('/nonexistent-runtime', incumbent, undefined, adoption)

  listing({ alivePtys: 1, liveRelays: 0, runningRelays: 0 })
  expect(await stopOverAdoption()).toBe(false)
  expect(daemon.disconnects).toBe(0)

  listing({ liveRelays: 1, runningRelays: 0 })
  expect(await stopOverAdoption()).toBe(true)
  expect(request.mock.calls.map(([type]) => type)).toEqual(['listSessions', ...RETIRED])
})

it('aborts without listing or stopping when the endpoint owner cannot be identified', async () => {
  daemon.identified = false
  listing({ liveRelays: 1, runningRelays: 0 })
  await expect(stop()).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
  expect(daemon.requests).toEqual([])
})

it('never stops a daemon with a running terminal or agent, or one that cannot say', async () => {
  for (const held of [
    { alivePtys: 1, liveRelays: 0, runningRelays: 0 },
    { liveRelays: 2, runningRelays: 1 },
    { liveRelays: 1 },
    // Malformed listings: more running than held, negative counts.
    { liveRelays: 1, runningRelays: 2 },
    { liveRelays: -1, runningRelays: 0 },
    { liveRelays: 1, runningRelays: -1 }
  ]) {
    daemon.requests = []
    listing(held)
    expect(await stop()).toEqual({ cleaned: false, killedCount: 0 })
    expect(daemon.requests).toEqual(['listSessions'])
  }
  daemon.requests = []
  daemon.listed = new Error('listSessions failed')
  expect(await stop()).toEqual({ cleaned: false, killedCount: 0 })
  expect(daemon.requests).not.toContain('shutdown')
})

it('keeps a daemon while any ended agent has output nobody collected, or it cannot say', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const kept: [string, unknown][] = [
    ['unread output', [endedRelay(), endedRelay({ ackedSeq: 4 })]],
    ['output still draining', [endedRelay(), endedRelay({ outputEnded: undefined })]],
    ['an unanswered request', [endedRelay(), endedRelay({ pendingCount: 1 })]],
    ['a client still reading', [endedRelay(), endedRelay({ attached: true })]],
    ['an agent that started again', [endedRelay(), endedRelay({ exit: null })]],
    ['an unusable cursor', [endedRelay(), endedRelay({ nextSeq: Number.NaN })]],
    ['fewer relays than counted', [endedRelay()]],
    ['a malformed listing', null],
    ['a failed listing', new Error('relayList failed')]
  ]
  for (const [name, relays] of kept) {
    daemon.requests = []
    listing({ liveRelays: 2, runningRelays: 0 })
    daemon.relays = relays
    expect(await stopStaleDaemonRunningNothing('/nonexistent-runtime', incumbent), name).toBe(false)
    expect(daemon.requests, name).toEqual(['listSessions', 'relayList'])
  }
})

it('stops only the daemon start it was given', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  listing({ liveRelays: 1, runningRelays: 0 })
  expect(await stopStaleDaemonRunningNothing('/nonexistent-runtime', null)).toBe(false)
  // Another daemon now owns the endpoint: never stopped.
  expect(
    await stopStaleDaemonRunningNothing('/nonexistent-runtime', { ...incumbent, pid: 7 })
  ).toBe(false)
  // So does a successor that reuses its pid.
  daemon.startedAtMs = 2_000
  expect(await stopStaleDaemonRunningNothing('/nonexistent-runtime', incumbent)).toBe(false)
  daemon.startedAtMs = incumbent.startedAtMs
  daemon.launchNonce = 'nonce-b'
  expect(await stopStaleDaemonRunningNothing('/nonexistent-runtime', incumbent)).toBe(false)
  daemon.launchNonce = incumbent.launchNonce
  expect(daemon.requests).toEqual([])
  expect(await stopStaleDaemonRunningNothing('/nonexistent-runtime', incumbent)).toBe(true)
  expect(daemon.requests).toEqual(RETIRED)
})

it('reports a daemon that got shutdown but did not exit in time, and keeps it', async () => {
  useFakeClock()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  daemon.exitsOnShutdown = false
  listingStuckRelay()

  await expect(settle(stop())).rejects.toBeInstanceOf(DaemonShutdownExitTimeoutError)

  daemon.requests = []
  const kept = stopStaleDaemonRunningNothing('/nonexistent-runtime', incumbent)
  expect(await settle(kept)).toBe(false)
  // Only the shutdown it already sent: no second stop and no kill.
  expect(daemon.requests).toEqual([...REFUSED, 'shutdown'])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not exit within 5 s'))
  expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('Stopped stale daemon'))
})

it.each([
  { name: 'a timed-out re-probe keeps it', reprobes: ['unknown'], gone: false },
  { name: 'refused then back keeps it', reprobes: ['missing', 'connected'], gone: false },
  { name: 'refused on two probes counts as stopped', reprobes: ['missing', 'refused'], gone: true }
])('after a shutdown exit timeout, $name', async ({ reprobes, gone }) => {
  useFakeClock()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  daemon.exitsOnShutdown = false
  exit.reprobes = [...reprobes]
  listingStuckRelay()

  const result = stopStaleDaemonRunningNothing('/nonexistent-runtime', incumbent)
  expect(await settle(result)).toBe(gone)
  expect(exit.reprobes).toEqual([])
  // The one shutdown it sent: never a second.
  expect(daemon.requests).toEqual([...REFUSED, 'shutdown'])
})
