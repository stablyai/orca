import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildProcessIndex, type ProcIndex } from '../../memory/process-index'
import { parseWindowsProcessSample } from '../../memory/windows-process-sample-parsing'
import { sanitizeCrashReportDetails } from '../../../shared/crash-reporting/crash-report-redaction'

const mocks = vi.hoisted(() => ({
  enumerateHostProcesses: vi.fn(),
  readExecutableNames: vi.fn(async () => undefined),
  getKnownLocalDaemonPid: vi.fn(() => 100),
  listRegisteredPtys: vi.fn()
}))

vi.mock('../../memory/host-process-index', () => ({
  enumerateHostProcesses: mocks.enumerateHostProcesses,
  readExecutableNames: mocks.readExecutableNames
}))
vi.mock('../../memory/local-daemon-pid', () => ({
  getKnownLocalDaemonPid: mocks.getKnownLocalDaemonPid
}))
vi.mock(import('../../memory/pty-registry'), async (importOriginal) => {
  const original = await importOriginal()
  mocks.listRegisteredPtys.mockImplementation(original.listRegisteredPtys)
  return { ...original, listRegisteredPtys: mocks.listRegisteredPtys }
})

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
  afterEach(() => vi.useRealTimers())

  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.enumerateHostProcesses.mockResolvedValue(makeProcIndex())
    const { registerPty } = await import('../../memory/pty-registry')
    registerPty({
      ptyId: 'p1',
      sessionId: 'repo::C:\\Private\\Workspace@@p1',
      pid: 200,
      worktreeId: null,
      paneKey: null
    })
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
    expect(fresh?.ptyTreeMemoryPreGoneTop1Name).toBe('pwsh')
    expect(mocks.listRegisteredPtys).toHaveBeenCalledTimes(1)
    expect(mocks.enumerateHostProcesses).toHaveBeenCalledWith({
      trackCpu: false,
      withNames: true,
      withStartTimes: true,
      withCommandRoles: true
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
    expect(cached?.ptyTreeMemoryPreGoneTop1Name).toBe('pwsh')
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
    expect(result?.ptyTreeMemoryPreGoneTop1Name).toBe('pwsh')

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

  it('attributes the same large workload after its PTY exits without retaining argv or workspace paths', async () => {
    const { capturePtyShutdownRequest, unregisterPty } = await import('../../memory/pty-registry')
    const { capturePtyTreeMemoryAtIncident, preGonePtyTreeMemoryDetails } =
      await import('./pre-gone-pty-tree-memory')
    const host = { platform: 'win32' as const, hostDetails: healthyWindowsHost }
    const command = String.raw`"C:\Program Files\nodejs\node.exe" C:\Private\Workspace\runner.js --customer=private-marker`
    const sample = makeProcIndex()
    const { rows } = parseWindowsProcessSample(
      `300\t200\t8192\t0\t0\t3000\t2048\tcodex.exe\n` +
        `400\t300\t8192\t0\t0\t4000\t53400576\tnode.exe\t${command}`
    )
    const live = buildProcessIndex([...sample.byPid.values(), ...rows], null, 'working-set')
    mocks.enumerateHostProcesses.mockResolvedValueOnce(live)
    const now = 10_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now + 10)
    const before = await capturePtyTreeMemoryAtIncident({ ...host, nowMs: now, monotonicMs: 1_000 })

    const markShutdownRequested = capturePtyShutdownRequest('p1')
    unregisterPty('p1', true)
    markShutdownRequested?.()
    const cached = preGonePtyTreeMemoryDetails(now + 20)
    expect(cached.ptyTreeMemoryPreGoneTop1PtyExitedAtMs).toEqual(expect.any(Number))
    expect(cached.ptyTreeMemoryPreGoneTop1SurvivedPtyExit).toBe(false)

    mocks.enumerateHostProcesses.mockResolvedValueOnce(
      buildProcessIndex([rows[1]], null, 'working-set')
    )
    const surviving = await capturePtyTreeMemoryAtIncident({
      ...host,
      nowMs: now + 20,
      monotonicMs: 31_000
    })
    const bundle = sanitizeCrashReportDetails(surviving ?? {})
    expect(bundle).toMatchObject({
      ptyTreeMemoryPreGoneTop1Pid: 400,
      ptyTreeMemoryPreGoneTop1ParentPid: 300,
      ptyTreeMemoryPreGoneTop1StartTicks: '4000',
      ptyTreeMemoryPreGoneTop1CommitMB: 52_149,
      ptyTreeMemoryPreGoneTop1AncestorPidsAtOwnership: '300,200',
      ptyTreeMemoryPreGoneTop1PtyRootPid: 200,
      ptyTreeMemoryPreGoneTop1PtyShutdownRequestedAtMs: expect.any(Number),
      ptyTreeMemoryPreGoneTop1PtyExitedAtMs: expect.any(Number),
      ptyTreeMemoryPreGoneTop1CommandClass: 'node-script',
      ptyTreeMemoryPreGoneTop1Agent: null,
      ptyTreeMemoryPreGoneTop1AncestorAgent: 'codex',
      ptyTreeMemoryPreGoneTop1SurvivedPtyExit: true
    })
    expect(bundle.ptyTreeMemoryPreGoneTop1PtySession).toMatch(/^[0-9a-f]{24}$/)
    expect(bundle.ptyTreeMemoryPreGoneTop1PtySession).toBe(
      before?.ptyTreeMemoryPreGoneTop1PtySession
    )
    expect(JSON.stringify([before, bundle])).not.toMatch(/private-marker|runner\.js|Workspace/)

    mocks.enumerateHostProcesses.mockResolvedValueOnce(
      buildProcessIndex([{ ...rows[1], startTicks: 5000n }], null, 'working-set')
    )
    const recycled = await capturePtyTreeMemoryAtIncident({
      ...host,
      nowMs: now + 30,
      monotonicMs: 61_000
    })
    expect(recycled?.ptyTreeMemoryPreGoneProcessCount).toBe(0)
    expect(recycled?.ptyTreeMemoryPreGoneTop1Pid).toBeUndefined()
  })

  it('rejects a child created before the registered process holding its parent PID', async () => {
    const { capturePtyTreeMemoryAtIncident } = await import('./pre-gone-pty-tree-memory')
    const index = makeProcIndex()
    mocks.enumerateHostProcesses.mockResolvedValueOnce(
      buildProcessIndex(
        [
          ...index.byPid.values(),
          {
            pid: 300,
            ppid: 200,
            startTicks: 1500n,
            cpu: 0,
            memory: 0,
            privateMemory: 60 * 1024 ** 3
          }
        ],
        null,
        'working-set'
      )
    )
    const result = await capturePtyTreeMemoryAtIncident({
      platform: 'win32',
      hostDetails: healthyWindowsHost
    })
    expect(result?.ptyTreeMemoryPreGoneProcessCount).toBe(1)
    expect(result?.ptyTreeMemoryPreGoneTop1Pid).toBe(200)
  })

  it('keeps the existing executable basename in Unix crash reports', async () => {
    const { capturePtyTreeMemoryAtIncident } = await import('./pre-gone-pty-tree-memory')
    const index = makeProcIndex()
    mocks.enumerateHostProcesses.mockResolvedValueOnce(
      buildProcessIndex(
        [
          ...index.byPid.values(),
          { pid: 300, ppid: 200, name: 'python3', cpu: 0, memory: 1024 ** 3 }
        ],
        null,
        'rss'
      )
    )
    const result = await capturePtyTreeMemoryAtIncident({
      platform: 'linux',
      hostDetails: { systemMemoryTotalMB: 16_384, systemMemoryAvailableMB: 8_192 }
    })
    expect(result?.ptyTreeMemoryPreGoneTop1Name).toBe('python3')
    expect(result?.ptyTreeMemoryPreGoneTop1Pid).toBeUndefined()
  })
})
