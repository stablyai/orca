import { beforeEach, describe, expect, it, vi } from 'vitest'
import { restartDaemon } from './daemon-provider-restart'

const sessions = new Set<string>()
const adapter = {
  getActiveSessionIds: () => [...sessions],
  fanoutSyntheticExits: () => sessions.clear()
}
const ensureRunning = vi.fn(async () => {
  throw new Error('stop after cleanup')
})
const cleanupDaemonForProtocol = vi.fn()
const primaryRelayClient = { name: 'primary' }
const lazyRelayClient = { name: 'lazy', getDaemonIdentity: () => ({ launchNonce: 'lazy' }) }
let connectedRelay: typeof lazyRelayClient | null
const stoppedRelayHosts: unknown[] = []

vi.mock('./daemon-provider-state', () => ({
  getDaemonSpawner: () => ({
    resetRespawnWindow: () => {},
    resetHandle: () => {},
    ensureRunning
  }),
  getDaemonProvider: () => adapter,
  getDaemonLifecycleEpoch: () => 0,
  getFullDaemonShutdownSeq: () => 0,
  getInFlightDaemonProviderInit: () => undefined,
  canStartDeferredDaemonForManualRestart: () => false,
  getProviderRelayHostClient: () => primaryRelayClient,
  replaceDaemonProvider: () => {}
}))
vi.mock('../../../provider-relay/provider-relay-channel', () => ({
  providerRelayChannelBound: () => true,
  providerRelayChannel: (client: unknown) => ({
    hostStopped: () => stoppedRelayHosts.push(client)
  })
}))
vi.mock('../../launch/daemon-launch-paths', () => ({
  getDaemonRuntimeDir: () => '/runtime',
  getDaemonHistoryDir: () => '/history'
}))
vi.mock('../../executable-host/macos/macos-retired-daemon-recovery', () => ({
  recoverRetiredMacDaemonJobs: async () => {}
}))
vi.mock('../../provider-relay/lazy-relay-daemon-host', () => ({
  relayRuntimeDirFor: (dir: string) => `${dir}/relay`,
  currentLazyRelayClient: () => connectedRelay,
  releaseCurrentLazyRelayClient: () => {
    connectedRelay = null
  }
}))
vi.mock('../../../ipc/pty/provider/listener-lifecycle', () => ({
  unbindLocalProviderListeners: () => {},
  rebindLocalProviderListeners: () => {}
}))
// Stop the restart once its sessions have been ended.
vi.mock('../../launch/daemon-protocol-cleanup', () => ({
  cleanupDaemonForProtocol: (...args: unknown[]) => cleanupDaemonForProtocol(...args)
}))

describe('daemon restart', () => {
  beforeEach(() => {
    sessions.clear()
    sessions.add('session-1')
    stoppedRelayHosts.length = 0
    connectedRelay = lazyRelayClient
    vi.clearAllMocks()
  })

  it('preserves live sessions if cleanup aborts before dispatching shutdown', async () => {
    cleanupDaemonForProtocol.mockRejectedValueOnce(new Error('Daemon cleanup canceled'))
    await expect(restartDaemon()).rejects.toThrow('Daemon cleanup canceled')
    expect([...sessions]).toEqual(['session-1'])
  })

  it('ends the relayed agents of each daemon it stopped, whose relayExit cannot come', async () => {
    cleanupDaemonForProtocol.mockResolvedValue({ cleaned: true, killedCount: 0 })
    await expect(restartDaemon()).rejects.toThrow('stop after cleanup')
    expect(stoppedRelayHosts).toHaveLength(2)
    expect(stoppedRelayHosts[0]).toBe(primaryRelayClient)
    expect(stoppedRelayHosts[1]).toBe(lazyRelayClient)
  })

  it('still relaunches the terminal daemon when the relay daemon will not stop', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanupDaemonForProtocol.mockImplementation(async (dir: string) => {
      if (dir === '/runtime/relay') {
        throw new Error('Timed out waiting for daemon self-shutdown')
      }
      return { cleaned: true, killedCount: 0 }
    })
    await expect(restartDaemon()).rejects.toThrow('stop after cleanup')
    expect(connectedRelay).toBe(lazyRelayClient)
    // Agents on a relay daemon that may still run are not counted as ended.
    expect(stoppedRelayHosts).toHaveLength(1)
    expect(stoppedRelayHosts[0]).toBe(primaryRelayClient)
    warn.mockRestore()
  })
})
