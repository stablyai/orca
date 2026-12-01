import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'

type RecordedAdapter = {
  fenced: boolean
  disconnectOnlyCalled: boolean
}

type LeaseState = {
  handle: DaemonProcessHandle | null
  held: boolean
  releaseCount: number
  rebindCalled: boolean
  adapters: RecordedAdapter[]
}

const state: LeaseState = {
  handle: null,
  held: false,
  releaseCount: 0,
  rebindCalled: false,
  adapters: []
}

let onHandshakeStart: (() => void) | null = null

vi.mock('../../launch/daemon-launch-paths', () => ({
  getDaemonRuntimeDir: () => '/runtime',
  getDaemonHistoryDir: () => '/history',
  resolveStaleDaemonRecycleVersion: () => null
}))

vi.mock('../../launch/daemon-out-of-process-launcher', () => ({
  createOutOfProcessLauncher: () => async () => {
    throw new Error('launcher should not run in unit test')
  },
  attributeNextDaemonReplacement: () => {}
}))

vi.mock('../../executable-host/windows/daemon-host-pinned-versions', () => ({
  collectPinnedDaemonVersions: () => new Set<string>(),
  recheckPinnedDaemonVersions: () => new Set<string>()
}))

vi.mock('../../executable-host/windows/daemon-host-prune', () => ({
  pruneOldDaemonHosts: async () => {}
}))

vi.mock('../../executable-host/macos/macos-retired-daemon-recovery', () => ({
  recoverRetiredMacDaemonJobs: async () => {}
}))

vi.mock('../../launch/daemon-protocol-cleanup', () => ({
  cleanupDaemonForProtocol: async () => ({ killedRelayCount: 0 })
}))

vi.mock('../../../ipc/pty/provider/listener-lifecycle', () => ({
  unbindLocalProviderListeners: () => {},
  rebindLocalProviderListeners: () => {
    state.rebindCalled = true
  }
}))

vi.mock('../../../ipc/pty/provider/registry', () => ({
  getLocalPtyProvider: () => ({}),
  setLocalPtyProvider: () => {}
}))

vi.mock('../../../memory/local-daemon-pid', () => ({
  setKnownLocalDaemonPidReader: () => {},
  setLocalDaemonPidReader: () => {}
}))

vi.mock('../../launch/daemon-spawner', () => {
  class FakeDaemonSpawner {
    readonly staleDaemonRecycleVersion: string | null = null
    async ensureRunning() {
      state.held = true
      state.handle = {
        releaseAdoptionLease: () => {
          state.held = false
          state.releaseCount += 1
        },
        shutdown: async () => {}
      }
      return {
        socketPath: '/runtime/daemon.sock',
        tokenPath: '/runtime/daemon.token'
      }
    }
    getHandle() {
      return state.handle
    }
    resetHandle() {
      state.handle = null
    }
    resetRespawnWindow() {}
    async shutdown() {}
  }

  return {
    DaemonSpawner: FakeDaemonSpawner,
    getDaemonPidPath: () => '/runtime/daemon.pid',
    getDaemonSocketPath: () => '/runtime/daemon.sock',
    getDaemonTokenPath: () => '/runtime/daemon.token'
  }
})

vi.mock('../adapter/daemon-pty-adapter', () => {
  class FakeDaemonPtyAdapter {
    private readonly record: RecordedAdapter = {
      fenced: false,
      disconnectOnlyCalled: false
    }
    constructor() {
      state.adapters.push(this.record)
    }
    async establishLifecycleLease() {
      onHandshakeStart?.()
      throw new Error('handshake rejected after ownership loss')
    }
    fenceOwnershipLoss() {
      this.record.fenced = true
    }
    async disconnectOnly() {
      this.record.disconnectOnlyCalled = true
    }
    dispose() {}
    getActiveSessionIds() {
      return []
    }
    fanoutSyntheticExits() {}
    hasRetiredForIdle() {
      return false
    }
  }

  return { DaemonPtyAdapter: FakeDaemonPtyAdapter }
})

describe('daemon adoption lease release on ownership loss', () => {
  beforeEach(() => {
    vi.resetModules()
    state.handle = null
    state.held = false
    state.releaseCount = 0
    state.rebindCalled = false
    state.adapters = []
    onHandshakeStart = null
  })

  it('releases the adoption lease during init when ownership is lost while handshake fails', async () => {
    const { initDaemonPtyProvider } = await import('./daemon-provider-init')
    const { fenceDaemonOwnershipLoss } = await import('./daemon-provider-state')
    onHandshakeStart = () => fenceDaemonOwnershipLoss()

    await expect(initDaemonPtyProvider()).rejects.toThrow('handshake rejected after ownership loss')

    expect(state.releaseCount).toBe(1)
    expect(state.held).toBe(false)
    expect(state.handle?.releaseAdoptionLease).toBeUndefined()
    expect(state.adapters[0]?.fenced).toBe(true)
    expect(state.adapters[0]?.disconnectOnlyCalled).toBe(false)
  })

  it('releases the adoption lease during restart when ownership is lost while handshake fails', async () => {
    const { restartDaemon } = await import('./daemon-provider-restart')
    const { fenceDaemonOwnershipLoss, installDaemonProvider } =
      await import('./daemon-provider-state')
    const { DaemonSpawner } = await import('../../launch/daemon-spawner')
    const { DaemonPtyAdapter } = await import('../adapter/daemon-pty-adapter')

    const spawner = new DaemonSpawner({
      runtimeDir: '/runtime',
      launcher: async () => {
        throw new Error('unused')
      }
    })
    const initialAdapter = new DaemonPtyAdapter({
      socketPath: '/runtime/daemon.sock',
      tokenPath: '/runtime/daemon.token',
      pidPath: '/runtime/daemon.pid',
      profileScope: '/runtime',
      runtimeDir: '/runtime',
      historyPath: '/history',
      respawn: async () => undefined
    })
    installDaemonProvider(spawner, initialAdapter)
    onHandshakeStart = () => fenceDaemonOwnershipLoss()

    await expect(restartDaemon()).rejects.toThrow('handshake rejected after ownership loss')

    expect(state.releaseCount).toBe(1)
    expect(state.held).toBe(false)
    expect(state.handle?.releaseAdoptionLease).toBeUndefined()
    expect(state.adapters[1]?.fenced).toBe(true)
    expect(state.adapters[1]?.disconnectOnlyCalled).toBe(false)
    expect(state.rebindCalled).toBe(false)
  })
})
