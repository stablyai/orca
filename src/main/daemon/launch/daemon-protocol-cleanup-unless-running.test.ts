// A stale daemon that refuses idle retirement only because its old code never settled ended agents
// is stopped, but never while a terminal or agent still runs in it (#57828).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ListSessionsResult } from '../protocol/daemon-rpc-contract'

const daemon = vi.hoisted(() => ({
  pid: 4242,
  listed: null as unknown,
  requests: [] as string[],
  alive: true,
  identified: true,
  exitsOnShutdown: true
}))

vi.mock('../transport/client/daemon-client', () => ({
  DaemonClient: class {
    async ensureConnected(): Promise<void> {}
    getDaemonIdentity() {
      return daemon.identified ? { pid: daemon.pid } : null
    }
    async request(type: string): Promise<unknown> {
      daemon.requests.push(type)
      if (type === 'listSessions' && daemon.listed instanceof Error) {
        throw daemon.listed
      }
      if (type === 'listSessions') {
        return daemon.listed
      }
      if (type === 'shutdown') {
        daemon.alive = !daemon.exitsOnShutdown
        exit.shutdownAt = Date.now()
      }
      return {}
    }
    disconnect(): void {}
  }
}))
// After a shutdown that did not finish, the self-shutdown wait ends with one probe at its deadline;
// any later probe is the stale-daemon stop's re-probe, answered from `reprobes` when set.
const exit = vi.hoisted(() => ({
  shutdownAt: Number.POSITIVE_INFINITY,
  lateProbes: 0,
  reprobes: [] as (boolean | Error)[]
}))
vi.mock('./daemon-launch-paths', () => ({
  probeDaemonSocket: async () => {
    if (Date.now() >= exit.shutdownAt + 5_000 && ++exit.lateProbes > 1 && exit.reprobes.length) {
      const answer = exit.reprobes.shift()
      if (answer instanceof Error) {
        throw answer
      }
      return answer
    }
    return daemon.alive
  }
}))

import {
  cleanupDaemonForProtocol,
  DAEMON_SELF_SHUTDOWN_WAIT_MS,
  DaemonShutdownExitTimeoutError
} from './daemon-protocol-cleanup'
import { DaemonEndpointOwnershipError } from './daemon-endpoint-adoption'
import { stopStaleDaemonRunningNothing } from './daemon-stale-ended-agents-stop'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'

const stop = () =>
  cleanupDaemonForProtocol('/nonexistent-runtime', PROTOCOL_VERSION, 4242, { unlessRunning: true })

function listing(result: Partial<ListSessionsResult> & { alivePtys?: number }): void {
  const ptys = Array.from({ length: result.alivePtys ?? 0 }, () => ({ isAlive: true }))
  daemon.listed = {
    sessions: ptys,
    liveRelays: result.liveRelays,
    runningRelays: result.runningRelays
  }
}

beforeEach(() => {
  daemon.requests = []
  daemon.alive = true
  daemon.identified = true
  daemon.exitsOnShutdown = true
  exit.shutdownAt = Number.POSITIVE_INFINITY
  exit.lateProbes = 0
  exit.reprobes = []
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('stops a daemon that holds only ended agents, counting the ones it discards', async () => {
  listing({ liveRelays: 2, runningRelays: 0 })
  expect(await stop()).toMatchObject({
    cleaned: true,
    killedCount: 0,
    killedRelayCount: 0,
    endedRelayCount: 2
  })
  expect(daemon.requests).toEqual(['listSessions', 'shutdown'])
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

it('stops only the stale daemon its pid record names', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  listing({ liveRelays: 1, runningRelays: 0 })
  expect(await stopStaleDaemonRunningNothing('/nonexistent-runtime', null)).toBe(false)
  // Another daemon now owns the endpoint: never stopped.
  expect(await stopStaleDaemonRunningNothing('/nonexistent-runtime', { pid: 7 })).toBe(false)
  expect(daemon.requests).toEqual([])
  expect(await stopStaleDaemonRunningNothing('/nonexistent-runtime', { pid: daemon.pid })).toBe(
    true
  )
  expect(daemon.requests).toEqual(['listSessions', 'shutdown'])
})

it('reports a daemon that got shutdown but did not exit in time, and keeps it', async () => {
  vi.useFakeTimers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  daemon.exitsOnShutdown = false
  listing({ liveRelays: 1, runningRelays: 0 })

  const stopped = stop()
  const timedOut = expect(stopped).rejects.toBeInstanceOf(DaemonShutdownExitTimeoutError)
  await vi.advanceTimersByTimeAsync(DAEMON_SELF_SHUTDOWN_WAIT_MS + 100)
  await timedOut

  daemon.requests = []
  const kept = stopStaleDaemonRunningNothing('/nonexistent-runtime', { pid: daemon.pid })
  await vi.advanceTimersByTimeAsync(DAEMON_SELF_SHUTDOWN_WAIT_MS + 100)
  expect(await kept).toBe(false)
  // Only the shutdown it already sent: no second stop and no kill.
  expect(daemon.requests).toEqual(['listSessions', 'shutdown'])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not exit within 5 s'))
  expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('Stopped stale daemon'))
})

it.each([
  { name: 'a re-probe that throws keeps it', reprobes: [new Error('probe failed')], gone: false },
  { name: 'absent then back keeps it', reprobes: [false, true], gone: false },
  { name: 'absent on two probes counts as stopped', reprobes: [false, false], gone: true }
])('after a shutdown exit timeout, $name', async ({ reprobes, gone }) => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  daemon.exitsOnShutdown = false
  exit.reprobes = [...reprobes]
  listing({ liveRelays: 1, runningRelays: 0 })

  const result = stopStaleDaemonRunningNothing('/nonexistent-runtime', { pid: daemon.pid })
  await vi.advanceTimersByTimeAsync(DAEMON_SELF_SHUTDOWN_WAIT_MS + 1_000)
  await expect(result).resolves.toBe(gone)
  expect(exit.reprobes).toEqual([])
  // The one shutdown it sent: never a second.
  expect(daemon.requests).toEqual(['listSessions', 'shutdown'])
})
