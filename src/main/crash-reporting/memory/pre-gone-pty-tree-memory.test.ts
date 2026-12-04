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

const ticks = (ms: number): bigint => 621355968000000000n + BigInt(ms) * 10_000n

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
        startTicks: ticks(1000)
      },
      {
        pid: 200,
        ppid: 100,
        cpu: 0,
        memory: 128 * 1024 * 1024,
        privateMemory: 256 * 1024 * 1024,
        name: 'pwsh.exe',
        startTicks: ticks(2000)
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
      rootStartedAtMs: 2000,
      incarnationId: 'incarnation-1',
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
    const { noteObservedPtyProcessExit, unregisterPty } = await import('../../memory/pty-registry')
    const { capturePtyTreeMemoryAtIncident, preGonePtyTreeMemoryDetails } =
      await import('./pre-gone-pty-tree-memory')
    const host = { platform: 'win32' as const, hostDetails: healthyWindowsHost }
    const command = String.raw`"C:\Program Files\nodejs\node.exe" C:\Private\Workspace\runner.js --customer=private-marker`
    const sample = makeProcIndex()
    const { rows } = parseWindowsProcessSample(
      `300\t200\t8192\t0\t0\t${ticks(3000)}\t2048\tcodex.exe\n` +
        `400\t300\t8192\t0\t0\t${ticks(4000)}\t53400576\tnode.exe\t${command}`
    )
    const live = buildProcessIndex([...sample.byPid.values(), ...rows], null, 'working-set')
    mocks.enumerateHostProcesses.mockResolvedValueOnce(live)
    const now = 10_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now + 10)
    const before = await capturePtyTreeMemoryAtIncident({ ...host, nowMs: now, monotonicMs: 1_000 })

    noteObservedPtyProcessExit('p1', 'incarnation-2', 0, { kind: 'operator_close' })
    noteObservedPtyProcessExit('p1', 'incarnation-1', -1, { kind: 'unknown', reason: 'host_lost' })
    expect(preGonePtyTreeMemoryDetails(now + 10).ptyTreeMemoryPreGoneTop1PtyExitedAtMs).toBeNull()
    noteObservedPtyProcessExit('p1', 'incarnation-1', 0, { kind: 'exited', exitCode: 0 })
    unregisterPty('p1')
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
      ptyTreeMemoryPreGoneTop1StartTicks: '621355968040000000',
      ptyTreeMemoryPreGoneTop1CommitMB: 52_149,
      ptyTreeMemoryPreGoneTop1AncestorPidsAtOwnership: '300,200',
      ptyTreeMemoryPreGoneTop1PtyRootPid: 200,
      ptyTreeMemoryPreGoneTop1PtyExitedAtMs: expect.any(Number),
      ptyTreeMemoryPreGoneTop1PtyExitKind: 'exited',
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
      buildProcessIndex(
        [{ ...rows[1], relativeStart: true, startTicks: 99999900000000000n }],
        null,
        'working-set'
      )
    )
    const fallback = await capturePtyTreeMemoryAtIncident({
      ...host,
      nowMs: now + 30,
      monotonicMs: 61_000
    })
    expect(fallback?.ptyTreeMemoryPreGoneIdentity).toBe('unknown')
    expect(fallback?.ptyTreeMemoryPreGoneTop1Pid).toBeUndefined()
    expect(preGonePtyTreeMemoryDetails(now + 40).ptyTreeMemoryPreGoneTop1Pid).toBeUndefined()

    mocks.enumerateHostProcesses.mockResolvedValueOnce(
      buildProcessIndex([rows[1]], null, 'working-set')
    )
    const recovered = await capturePtyTreeMemoryAtIncident({
      ...host,
      nowMs: now + 40,
      monotonicMs: 91_000
    })
    expect(recovered?.ptyTreeMemoryPreGoneTop1Pid).toBe(400)
    expect(recovered?.ptyTreeMemoryPreGoneTop1SurvivedPtyExit).toBe(true)
  })

  it('keeps the last valid sample when an exit races an in-flight sweep', async () => {
    const { noteObservedPtyProcessExit, unregisterPty } = await import('../../memory/pty-registry')
    const { capturePtyTreeMemoryAtIncident, preGonePtyTreeMemoryDetails } =
      await import('./pre-gone-pty-tree-memory')
    const host = { platform: 'win32' as const, hostDetails: healthyWindowsHost }
    const child = {
      pid: 400,
      ppid: 200,
      cpu: 0,
      memory: 2048,
      privateMemory: 4096 * 1024 ** 2,
      startTicks: ticks(4000),
      name: 'node'
    }
    const live = buildProcessIndex([...makeProcIndex().byPid.values(), child], null, 'working-set')
    let finishSweep!: (index: ProcIndex) => void
    mocks.enumerateHostProcesses.mockResolvedValueOnce(live).mockImplementationOnce(
      () =>
        new Promise<ProcIndex>((resolve) => {
          finishSweep = resolve
        })
    )
    await capturePtyTreeMemoryAtIncident({ ...host, nowMs: 10_000, monotonicMs: 1_000 })
    const pending = capturePtyTreeMemoryAtIncident({ ...host, nowMs: 40_000, monotonicMs: 31_000 })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(40_001)
    noteObservedPtyProcessExit('p1', 'incarnation-1', 0, { kind: 'exited', exitCode: 0 })
    unregisterPty('p1')
    finishSweep(live)

    expect(await pending).toBeNull()
    expect(preGonePtyTreeMemoryDetails(40_002)).toMatchObject({
      ptyTreeMemoryPreGoneSampleAgeMs: 30_002,
      ptyTreeMemoryPreGoneTop1Pid: 400,
      ptyTreeMemoryPreGoneTop1PtyExitedAtMs: 40_001,
      ptyTreeMemoryPreGoneTop1SurvivedPtyExit: false
    })
  })

  it.each(['typeperf', 'older daemon'])(
    'keeps memory totals with unknown identity from %s',
    async (source) => {
      const { registerPty, unregisterPty } = await import('../../memory/pty-registry')
      const { capturePtyTreeMemoryAtIncident } = await import('./pre-gone-pty-tree-memory')
      const rows = [
        ...makeProcIndex().byPid.values(),
        {
          pid: 400,
          ppid: 200,
          cpu: 0,
          memory: 128 * 1024 ** 2,
          privateMemory: 4096 * 1024 ** 2,
          startTicks: ticks(4000),
          name: 'node'
        }
      ]
      if (source === 'older daemon') {
        unregisterPty('p1')
        registerPty({
          ptyId: 'legacy',
          sessionId: 'legacy',
          pid: 200,
          worktreeId: null,
          paneKey: null,
          incarnationId: 'legacy-incarnation'
        })
      }
      const sampled =
        source === 'typeperf' ? rows.map((row) => ({ ...row, relativeStart: true as const })) : rows
      mocks.enumerateHostProcesses.mockResolvedValueOnce(
        buildProcessIndex(sampled, null, 'working-set')
      )
      const details = await capturePtyTreeMemoryAtIncident({
        platform: 'win32',
        hostDetails: healthyWindowsHost
      })
      expect(details).toMatchObject({
        ptyTreeMemoryPreGoneProcessCount: 2,
        ptyTreeMemoryPreGoneMemoryMB: 256,
        ptyTreeMemoryPreGoneCommitMB: 4352,
        ptyTreeMemoryPreGoneIdentity: 'unknown',
        ptyTreeMemoryPreGoneTop1CommitMB: 4096,
        ptyTreeMemoryPreGoneTop1Identity: 'unknown'
      })
      expect(details?.ptyTreeMemoryPreGoneTop1Pid).toBeUndefined()
      expect(details?.ptyTreeMemoryPreGoneTop1CommandClass).toBeUndefined()
      unregisterPty('legacy')
    }
  )

  it('keeps an acknowledged close registered until its matching observed exit', async () => {
    const { listRegisteredPtys, noteObservedPtyProcessExit, unregisterPty } =
      await import('../../memory/pty-registry')
    const registration = listRegisteredPtys().find(({ ptyId }) => ptyId === 'p1')!
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(15_000)
    unregisterPty('p1', true)
    noteObservedPtyProcessExit('p1', 'incarnation-2', 0, { kind: 'operator_close' })
    noteObservedPtyProcessExit('p1', 'incarnation-1', -1, { kind: 'unknown', reason: 'host_lost' })
    expect(listRegisteredPtys()).toContain(registration)
    expect(registration.lifetime?.exit).toBeUndefined()

    noteObservedPtyProcessExit('p1', 'incarnation-1', 0, { kind: 'operator_close' })
    expect(listRegisteredPtys()).not.toContain(registration)
    expect(registration.lifetime?.exit).toEqual({ atMs: 15_000, kind: 'operator_close' })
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
            startTicks: ticks(1500),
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

  it('never claims the descendants of a reused root PID even on the first sample', async () => {
    const { capturePtyTreeMemoryAtIncident } = await import('./pre-gone-pty-tree-memory')
    const index = makeProcIndex()
    index.byPid.get(200)!.startTicks = ticks(2100)
    mocks.enumerateHostProcesses.mockResolvedValueOnce(
      buildProcessIndex(
        [
          ...index.byPid.values(),
          {
            pid: 300,
            ppid: 200,
            startTicks: ticks(2200),
            cpu: 0,
            memory: 0,
            privateMemory: 60 * 1024 ** 3,
            name: 'node'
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
    expect(result?.ptyTreeMemoryPreGoneProcessCount).toBe(0)
    expect(result?.ptyTreeMemoryPreGoneIdentity).toBe('unknown')
    expect(result?.ptyTreeMemoryPreGoneTop1CommandClass).toBeUndefined()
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
