import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  describeTerminalExitCause,
  resolveUnreportedExitCause,
  type TerminalExitCause
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { restartDaemon } from './daemon-provider-restart'

const exits: { code: number; cause?: TerminalExitCause }[] = []
const adapter = {
  getActiveSessionIds: () => ['session-1'],
  fanoutSyntheticExits: (code: number, exit: { cause?: TerminalExitCause }) =>
    exits.push({ code, ...exit })
}
const ensureRunning = vi.fn(async () => {
  throw new Error('stop after cleanup')
})
const cleanupDaemonForProtocol = vi.fn()
const primaryRelayClient = { name: 'primary' }
const lazyRelayClient = { name: 'lazy' }
const releaseCurrentLazyRelayClient = vi.fn(() => lazyRelayClient)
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
  releaseCurrentLazyRelayClient: () => releaseCurrentLazyRelayClient()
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
    exits.length = 0
    stoppedRelayHosts.length = 0
    vi.clearAllMocks()
  })

  it('ends its sessions as host loss, not as a stop that was never confirmed', async () => {
    cleanupDaemonForProtocol.mockRejectedValueOnce(new Error('stop after fan-out'))
    await expect(restartDaemon()).rejects.toThrow('stop after fan-out')
    expect(exits).toHaveLength(1)
    // As the runtime reads it: a missing cause falls back to the bare code.
    const [exit] = exits
    expect(describeTerminalExitCause(exit.cause ?? resolveUnreportedExitCause(exit.code))).toBe(
      'Agent process lost; its terminal host or session is gone'
    )
  })

  it('disconnects lazy relay clients and cleans up <runtimeDir>/relay on full restart', async () => {
    cleanupDaemonForProtocol.mockResolvedValue({
      cleaned: true,
      killedCount: 0,
      killedRelayCount: 1
    })
    await expect(restartDaemon()).rejects.toThrow('stop after cleanup')
    expect(releaseCurrentLazyRelayClient).toHaveBeenCalledTimes(1)
    expect(cleanupDaemonForProtocol).toHaveBeenCalledWith('/runtime', PROTOCOL_VERSION, undefined)
    expect(cleanupDaemonForProtocol).toHaveBeenCalledWith('/runtime/relay', PROTOCOL_VERSION)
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
    expect(ensureRunning).toHaveBeenCalledTimes(1)
    // Agents on a relay daemon that may still run are not counted as ended.
    expect(stoppedRelayHosts).toHaveLength(1)
    expect(stoppedRelayHosts[0]).toBe(primaryRelayClient)
    warn.mockRestore()
  })
})
