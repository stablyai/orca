// A packaged daemon left over from before an update, kept because it was busy, is replaced once its
// terminals and agents drain, on every platform (#57828).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { stale } = vi.hoisted(() => ({ stale: { value: true } }))
vi.mock('../../launch/daemon-bundle-staleness', () => ({
  isDaemonStaleForCurrentBundle: async () => stale.value
}))

import { DaemonConnectionLostError } from '../../protocol/daemon-errors'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { STALE_BUNDLE_RECHECK_MS } from './stale-bundle-recheck'

let live: { sessions: number; relays: number }

function staleAdapter(): { adapter: DaemonPtyAdapter; respawns: string[] } {
  const respawns: string[] = []
  const adapter = new DaemonPtyAdapter({
    socketPath: '/nonexistent',
    tokenPath: '/nonexistent',
    runtimeDir: '/nonexistent-runtime',
    packagedAppVersion: '1.4.291',
    respawn: async (reason) => {
      respawns.push(reason)
    }
  })
  Object.assign(adapter, {
    ensureConnected: async () => {},
    client: {
      ensureConnected: async () => {},
      disconnect: () => {},
      request: async (method: string) => {
        if (method !== 'listSessions') {
          throw new Error(`unexpected ${method}`)
        }
        return {
          sessions: Array.from({ length: live.sessions }, (_, index) => ({
            sessionId: `s-${index}`,
            isAlive: true
          })),
          liveRelays: live.relays
        }
      }
    }
  })
  return { adapter, respawns }
}

beforeEach(() => {
  vi.useFakeTimers()
  stale.value = true
  live = { sessions: 1, relays: 1 }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps re-checking a busy stale daemon and replaces it at its first idle check', async () => {
  const { adapter, respawns } = staleAdapter()
  adapter.watchStaleBundleDaemon()

  // A terminal and a kept agent: preserved, and looked at again later.
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual([])
  // Terminals gone, an agent still kept: the agent alone keeps it too.
  live = { sessions: 0, relays: 1 }
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual([])

  live = { sessions: 0, relays: 0 }
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(respawns).toEqual(['stale_bundle'])
  adapter.dispose()
})

it('stops once the daemon is current, and never fires after dispose', async () => {
  const current = staleAdapter()
  stale.value = false
  current.adapter.watchStaleBundleDaemon()
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  live = { sessions: 0, relays: 0 }
  stale.value = true
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS * 3)
  expect(current.respawns).toEqual([])

  const disposed = staleAdapter()
  disposed.adapter.watchStaleBundleDaemon()
  disposed.adapter.dispose()
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS * 3)
  expect(disposed.respawns).toEqual([])
})

it('watches nothing for an unpackaged (dev) app', async () => {
  const respawns: string[] = []
  const adapter = new DaemonPtyAdapter({
    socketPath: '/nonexistent',
    tokenPath: '/nonexistent',
    runtimeDir: '/nonexistent-runtime',
    packagedAppVersion: null,
    respawn: async (reason) => {
      respawns.push(reason)
    }
  })
  live = { sessions: 0, relays: 0 }
  adapter.watchStaleBundleDaemon()
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS * 2)
  expect(respawns).toEqual([])
})

it('recycles stale packaged daemons on Windows and Linux desktops too, never in dev', async () => {
  const { setAppEnvironment } = await import('../../../../shared/app-lifecycle/app-environment')
  const { resolveStaleDaemonRecycleVersion } = await import('../../launch/daemon-launch-paths')
  const environment = (packaged: boolean) => ({
    getPath: () => '/nonexistent',
    getAppPath: () => '/nonexistent',
    getVersion: () => '1.4.291',
    isPackaged: () => packaged,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  for (const platform of ['win32', 'linux', 'darwin'] as const) {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    setAppEnvironment(environment(true))
    expect(resolveStaleDaemonRecycleVersion()).toBe('1.4.291')
    setAppEnvironment(environment(false))
    expect(resolveStaleDaemonRecycleVersion()).toBeNull()
  }
})

it('disconnects client and skips respawn when disposed mid-stale-probe, without interrupting shutdownIfIdle', async () => {
  live = { sessions: 0, relays: 0 }
  const { adapter, respawns } = staleAdapter()
  const enteredConnect = Promise.withResolvers<void>()
  const connectGate = Promise.withResolvers<void>()
  let connected = false
  let connectCalls = 0
  let disconnectCalls = 0
  Object.assign(adapter, {
    client: {
      ensureConnected: async () => {
        connectCalls++
        enteredConnect.resolve()
        await connectGate.promise
        connected = true
      },
      disconnect: () => {
        disconnectCalls++
        connected = false
      },
      request: async () => ({ sessions: [], liveRelays: 0 })
    }
  })

  adapter.watchStaleBundleDaemon()
  const tick = vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  await enteredConnect.promise
  adapter.dispose()
  connectGate.resolve()
  await tick

  expect(connectCalls).toBe(1)
  expect(disconnectCalls).toBeGreaterThanOrEqual(1)
  expect(connected).toBe(false)
  expect(respawns).toEqual([])

  // Idle retirement sets respawnAdoptionClosed temporarily: an in-flight probe must NOT disconnect client.
  const idle = staleAdapter()
  const idleEntered = Promise.withResolvers<void>()
  const idleGate = Promise.withResolvers<void>()
  let idleConnected = true
  let idleDisconnects = 0
  Object.assign(idle.adapter, {
    client: {
      ensureConnected: async () => {
        if (idleDisconnects === 0) {
          idleEntered.resolve()
          await idleGate.promise
        }
      },
      disconnect: () => {
        idleDisconnects++
        idleConnected = false
      },
      getDaemonIdentity: () => ({ pid: 10, startedAtMs: 1_000, launchNonce: 'n-1' }),
      request: async (method: string) =>
        method === 'shutdownIfIdle' ? { retiring: false } : { sessions: [], liveRelays: 0 }
    }
  })
  idle.adapter.watchStaleBundleDaemon()
  const idleTick = vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  await idleEntered.promise
  const retirePromise = idle.adapter.requestIdleRetirement('n-1')
  idleGate.resolve()
  await idleTick
  const retireResult = await retirePromise
  expect(retireResult.state).toBe('busy')
  expect(idleDisconnects).toBe(0)
  expect(idleConnected).toBe(true)
  expect(idle.adapter.isIdleRetirementAdmissionClosed()).toBe(false)
  idle.adapter.dispose()

  // A throwing console.warn inside doRespawn must not prevent respawnFn from running.
  const warnThrow = staleAdapter()
  vi.spyOn(console, 'warn').mockImplementation(() => {
    throw new Error('broken stderr')
  })
  warnThrow.adapter.watchStaleBundleDaemon()
  await vi.advanceTimersByTimeAsync(STALE_BUNDLE_RECHECK_MS)
  expect(warnThrow.respawns).toEqual(['stale_bundle'])
  warnThrow.adapter.dispose()

  // Disposing while requestIdleRetirement is in flight must stay permanently closed even after reject.
  const perm = staleAdapter()
  const idleRejectGate = Promise.withResolvers<void>()
  let permCalls = 0
  Object.assign(perm.adapter, {
    ensureConnected: async () => {
      throw new DaemonConnectionLostError('daemon gone')
    },
    client: {
      ensureConnected: async () => {
        permCalls++
        if (permCalls === 1) {
          await idleRejectGate.promise
        }
        throw new DaemonConnectionLostError('daemon gone')
      },
      disconnect: () => {},
      hasObservedAuthenticatedDisconnect: () => false,
      getDaemonIdentity: () => ({ pid: 11, startedAtMs: 1_000, launchNonce: 'n-perm' }),
      request: async () => {
        throw new DaemonConnectionLostError('daemon gone')
      }
    }
  })
  const permRetire = perm.adapter.requestIdleRetirement('n-perm')
  perm.adapter.dispose()
  idleRejectGate.resolve()
  expect((await permRetire).state).toBe('unverifiable')
  // Adapter must remain permanently closed — late withDaemonRetry on daemon-gone error cannot respawn.
  await expect(perm.adapter.listProcesses()).rejects.toBeInstanceOf(DaemonConnectionLostError)
  expect(perm.respawns).toEqual([])
})
