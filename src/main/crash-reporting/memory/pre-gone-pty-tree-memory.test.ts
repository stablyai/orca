import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildProcessIndex, type ProcIndex } from '../../memory/process-index'

const mocks = vi.hoisted(() => ({
  enumerateHostProcesses: vi.fn(),
  readExecutableNames: vi.fn(async () => undefined),
  getKnownLocalDaemonPid: vi.fn(() => 100),
  listRegisteredPtys: vi.fn(() => [{ ptyId: 'p1', pid: 200 }]),
  hasRegisteredPtyWithPid: vi.fn(() => true)
}))

vi.mock('../../memory/host-process-index', () => ({
  enumerateHostProcesses: mocks.enumerateHostProcesses,
  readExecutableNames: mocks.readExecutableNames
}))
vi.mock('../../memory/local-daemon-pid', () => ({
  getKnownLocalDaemonPid: mocks.getKnownLocalDaemonPid
}))
vi.mock('../../memory/pty-registry', () => ({
  listRegisteredPtys: mocks.listRegisteredPtys,
  hasRegisteredPtyWithPid: mocks.hasRegisteredPtyWithPid
}))

function makeProcIndex(): ProcIndex {
  return buildProcessIndex(
    [
      {
        pid: 100,
        ppid: 1,
        cpu: 0,
        memory: 64 * 1024 * 1024,
        privateMemory: 64 * 1024 * 1024,
        name: 'node.exe',
        startTicks: 1000n
      },
      {
        pid: 200,
        ppid: 100,
        cpu: 0,
        memory: 128 * 1024 * 1024,
        privateMemory: 256 * 1024 * 1024,
        name: 'pwsh.exe',
        startTicks: 2000n
      }
    ],
    null,
    'working-set'
  )
}

const healthyWindowsHost = {
  systemMemorySwapTotalMB: 32_768,
  systemMemorySwapFreeMB: 8_192
}

const pressuredWindowsHost = {
  systemMemorySwapTotalMB: 32_768,
  systemMemorySwapFreeMB: 1_024
}

const exhaustedWindowsHost = {
  systemMemorySwapTotalMB: 32_768,
  systemMemorySwapFreeMB: 128
}

describe('capturePtyTreeMemoryAtIncident', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.enumerateHostProcesses.mockResolvedValue(makeProcIndex())
  })

  it('refuses to spawn below the 256 MB headroom floor and preserves cached age on fallback', async () => {
    const mod = await import('./pre-gone-pty-tree-memory')

    const denied = await mod.capturePtyTreeMemoryAtIncident({
      platform: 'win32',
      hostDetails: exhaustedWindowsHost,
      nowMs: 1_000,
      monotonicMs: 1_000
    })
    expect(denied).toBeNull()
    expect(mocks.enumerateHostProcesses).toHaveBeenCalledTimes(0)
    expect(mocks.listRegisteredPtys).toHaveBeenCalledTimes(0)

    const fresh = await mod.capturePtyTreeMemoryAtIncident({
      platform: 'win32',
      hostDetails: healthyWindowsHost,
      nowMs: 10_000,
      monotonicMs: 10_000
    })
    expect(fresh?.ptyTreeMemoryPreGoneTop1Name).toBe('pwsh.exe')
    expect(mocks.listRegisteredPtys).toHaveBeenCalledTimes(1)
    expect(mocks.enumerateHostProcesses).toHaveBeenCalledWith({
      trackCpu: false,
      withNames: true,
      withStartTimes: true
    })

    const cached = await mod.capturePtyTreeMemoryAtIncident({
      allowCachedFallback: true,
      platform: 'win32',
      hostDetails: exhaustedWindowsHost,
      nowMs: 15_000,
      monotonicMs: 15_000
    })
    expect(mocks.enumerateHostProcesses).toHaveBeenCalledTimes(1)
    expect(mocks.listRegisteredPtys).toHaveBeenCalledTimes(1)
    expect(cached?.ptyTreeMemoryPreGoneSampleAgeMs).toBe(5_000)
    expect(cached?.ptyTreeMemoryPreGoneTop1Name).toBe('pwsh.exe')
  })

  it('shares in-flight sweeps with the pressure sampler and enforces the shared hourly token budget', async () => {
    let resolveSweep!: (value: ProcIndex) => void
    mocks.enumerateHostProcesses.mockImplementationOnce(
      () =>
        new Promise<ProcIndex>((resolve) => {
          resolveSweep = resolve
        })
    )
    const mod = await import('./pre-gone-pty-tree-memory')

    mod.notePreGoneHostMemorySample(pressuredWindowsHost, 1_000, 'win32', 1_000)
    const joined = mod.capturePtyTreeMemoryAtIncident({
      platform: 'win32',
      hostDetails: healthyWindowsHost,
      nowMs: 1_050,
      monotonicMs: 1_050
    })
    expect(mocks.enumerateHostProcesses).toHaveBeenCalledTimes(1)
    resolveSweep(makeProcIndex())
    const result = await joined
    expect(result?.ptyTreeMemoryPreGoneTop1Name).toBe('pwsh.exe')

    // 120 sequential calls across 1 hour (30 s apart): 1 already spent + 3 initial + 12 refills = 16 max.
    for (let i = 1; i <= 120; i += 1) {
      const t = 1_000 + i * 30_000
      await mod.capturePtyTreeMemoryAtIncident({
        platform: 'win32',
        hostDetails: healthyWindowsHost,
        nowMs: t,
        monotonicMs: t
      })
    }
    expect(mocks.enumerateHostProcesses).toHaveBeenCalledTimes(16)
  })

  it('omits commit for a daemon with no unattributed descendants when no commit counter was read', async () => {
    mocks.enumerateHostProcesses.mockResolvedValue(
      buildProcessIndex(
        [
          { pid: 100, ppid: 1, cpu: 0, memory: 64 * 1024 * 1024, startTicks: 1000n },
          { pid: 200, ppid: 100, cpu: 0, memory: 128 * 1024 * 1024, startTicks: 2000n }
        ],
        null,
        'rss'
      )
    )
    const mod = await import('./pre-gone-pty-tree-memory')

    const details = await mod.capturePtyTreeMemoryAtIncident({
      platform: 'win32',
      hostDetails: healthyWindowsHost,
      nowMs: 1_000,
      monotonicMs: 1_000
    })
    expect(details?.ptyTreeMemoryPreGoneDaemonMemoryMB).toBe(64)
    expect(details?.ptyTreeMemoryPreGoneUnattributedMemoryMB).toBe(0)
    expect(details).not.toHaveProperty('ptyTreeMemoryPreGoneUnattributedCommitMB')
    expect(details).not.toHaveProperty('ptyTreeMemoryPreGoneCommitMB')
  })

  it('records nothing when no registered PTY is in the sweep', async () => {
    mocks.enumerateHostProcesses.mockResolvedValue(
      buildProcessIndex([{ pid: 100, ppid: 1, cpu: 0, memory: 1024 }], null, 'rss')
    )
    const mod = await import('./pre-gone-pty-tree-memory')

    const details = await mod.capturePtyTreeMemoryAtIncident({
      platform: 'win32',
      hostDetails: healthyWindowsHost,
      nowMs: 1_000,
      monotonicMs: 1_000
    })
    expect(details).toBeNull()
  })
})
