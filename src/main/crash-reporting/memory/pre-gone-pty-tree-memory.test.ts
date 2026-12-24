import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildProcessIndex, type ProcIndex, type ProcRow } from '../../memory/process-index'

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

const MB = 1024 * 1024

function proc(pid: number, ppid: number, name: string, mb: number): ProcRow {
  return {
    pid,
    ppid,
    cpu: 0,
    memory: mb * MB,
    privateMemory: mb * 2 * MB,
    name,
    startTicks: BigInt(pid)
  }
}

/** Loads the sampler with these chat agents live, against this process table. */
async function samplerWithAgents(agentPids: number[], rows: ProcRow[]) {
  const registry = await import('../../memory/agent-process-registry')
  for (const pid of agentPids) {
    registry.registerAgentProcess(pid)
    registry.noteAgentProcessChat(pid, `secret-chat-${pid}`)
  }
  mocks.enumerateHostProcesses.mockResolvedValue(buildProcessIndex(rows, null, 'working-set'))
  return import('./pre-gone-pty-tree-memory')
}

function useTerminals(pids: number[]): void {
  mocks.listRegisteredPtys.mockReturnValue(pids.map((pid) => ({ ptyId: `p${pid}`, pid })))
  mocks.hasRegisteredPtyWithPid.mockReturnValue(pids.length > 0)
}

const healthyIncident = {
  platform: 'win32' as const,
  hostDetails: healthyWindowsHost,
  nowMs: 1_000,
  monotonicMs: 1_000
}

describe('capturePtyTreeMemoryAtIncident', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    useTerminals([200])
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

  it('sweeps at low memory with only chats open and reports their trees', async () => {
    useTerminals([])
    const mod = await samplerWithAgents(
      [300, 400],
      [
        proc(100, 1, 'orca-daemon', 10),
        // Started before the daemon, so its parent PID was reused.
        proc(50, 100, 'older', 70),
        proc(300, 100, 'claude', 50),
        proc(301, 300, 'node', 20),
        proc(400, 1, 'codex', 30),
        proc(900, 1, 'unrelated', 999)
      ]
    )

    mod.notePreGoneHostMemorySample(pressuredWindowsHost, 1_000, 'win32', 1_000)
    await vi.waitFor(() => expect(mod.preGonePtyTreeMemoryDetails(1_000)).not.toEqual({}))

    expect(mod.preGonePtyTreeMemoryDetails(1_000)).toEqual({
      ptyTreeMemoryPreGoneSampleAgeMs: 0,
      ptyTreeMemoryPreGonePtyCount: 0,
      ptyTreeMemoryPreGoneProcessCount: 0,
      ptyTreeMemoryPreGoneMemoryMetric: 'working-set',
      ptyTreeMemoryPreGoneMemoryMB: 0,
      ptyTreeMemoryPreGoneCommitMB: 0,
      ptyTreeMemoryPreGoneAgentCount: 2,
      ptyTreeMemoryPreGoneAgentProcessCount: 3,
      ptyTreeMemoryPreGoneAgentMemoryMB: 100,
      ptyTreeMemoryPreGoneAgentCommitMB: 200,
      ptyTreeMemoryPreGoneDaemonMemoryMB: 10,
      ptyTreeMemoryPreGoneDaemonCommitMB: 20,
      ptyTreeMemoryPreGoneUnattributedMemoryMB: 0,
      ptyTreeMemoryPreGoneUnattributedCommitMB: 0,
      ptyTreeMemoryPreGoneProgram1Name: 'claude',
      ptyTreeMemoryPreGoneProgram1ProcessCount: 1,
      ptyTreeMemoryPreGoneProgram1MemoryMB: 50,
      ptyTreeMemoryPreGoneProgram1CommitMB: 100,
      ptyTreeMemoryPreGoneProgram2Name: 'codex',
      ptyTreeMemoryPreGoneProgram2ProcessCount: 1,
      ptyTreeMemoryPreGoneProgram2MemoryMB: 30,
      ptyTreeMemoryPreGoneProgram2CommitMB: 60,
      ptyTreeMemoryPreGoneProgram3Name: 'node',
      ptyTreeMemoryPreGoneProgram3ProcessCount: 1,
      ptyTreeMemoryPreGoneProgram3MemoryMB: 20,
      ptyTreeMemoryPreGoneProgram3CommitMB: 40
    })
  })

  it('counts a process both groups reach once, as terminal memory', async () => {
    const mod = await samplerWithAgents(
      // 201 runs inside the terminal; 300 is a chat beside it.
      [201, 300],
      [proc(200, 1, 'pwsh', 10), proc(201, 200, 'claude', 40), proc(300, 1, 'claude', 5)]
    )

    const details = await mod.capturePtyTreeMemoryAtIncident(healthyIncident)

    expect(details).toMatchObject({
      ptyTreeMemoryPreGonePtyCount: 1,
      ptyTreeMemoryPreGoneProcessCount: 2,
      ptyTreeMemoryPreGoneMemoryMB: 50,
      ptyTreeMemoryPreGoneAgentCount: 2,
      ptyTreeMemoryPreGoneAgentProcessCount: 1,
      ptyTreeMemoryPreGoneAgentMemoryMB: 5,
      ptyTreeMemoryPreGoneProgram1Name: 'claude',
      ptyTreeMemoryPreGoneProgram1ProcessCount: 2,
      ptyTreeMemoryPreGoneProgram1MemoryMB: 45
    })
  })

  it('leaves an agent older than the terminal whose reused PID it names to the agent total', async () => {
    const mod = await samplerWithAgents(
      [150],
      [
        proc(150, 200, 'claude', 40),
        proc(151, 150, 'node', 20),
        proc(200, 1, 'pwsh', 10),
        proc(201, 200, 'git', 5)
      ]
    )

    expect(await mod.capturePtyTreeMemoryAtIncident(healthyIncident)).toMatchObject({
      ptyTreeMemoryPreGoneProcessCount: 2,
      ptyTreeMemoryPreGoneMemoryMB: 15,
      ptyTreeMemoryPreGoneAgentProcessCount: 2,
      ptyTreeMemoryPreGoneAgentMemoryMB: 60
    })
  })

  it('reports a terminal-only host with no agent memory', async () => {
    const mod = await samplerWithAgents([], [proc(200, 1, 'pwsh', 10)])

    expect(await mod.capturePtyTreeMemoryAtIncident(healthyIncident)).toMatchObject({
      ptyTreeMemoryPreGoneMemoryMB: 10,
      ptyTreeMemoryPreGoneAgentCount: 0,
      ptyTreeMemoryPreGoneAgentProcessCount: 0,
      ptyTreeMemoryPreGoneAgentMemoryMB: 0
    })
  })

  it('ranks five programs by summed commit, so many small processes outrank one large one', async () => {
    const mod = await samplerWithAgents(
      [300],
      [
        proc(200, 1, 'pwsh', 90),
        ...Array.from({ length: 60 }, (_, i) => proc(1_000 + i, 200, 'node', 1)),
        proc(300, 1, 'claude', 80),
        ...Array.from({ length: 40 }, (_, i) => proc(2_000 + i, 300, 'node', 1)),
        proc(301, 300, 'bun', 7),
        proc(302, 300, 'git', 6),
        proc(303, 300, 'rg', 5)
      ]
    )

    const details = (await mod.capturePtyTreeMemoryAtIncident(healthyIncident)) ?? {}

    const programs = Object.entries(details).filter(([key]) => /Program\d+Name$/.test(key))
    expect(programs.map(([, name]) => name)).toEqual(['node', 'pwsh', 'claude', 'bun', 'git'])
    expect(details).toMatchObject({
      ptyTreeMemoryPreGoneProgram1ProcessCount: 100,
      ptyTreeMemoryPreGoneProgram1CommitMB: 200
    })
  })

  it('leaves out chat ids, and programs that are not under Orca', async () => {
    const mod = await samplerWithAgents(
      [300],
      [proc(200, 1, 'pwsh', 1), proc(300, 1, 'claude', 1), proc(900, 1, 'private-app', 999)]
    )

    const report = JSON.stringify(await mod.capturePtyTreeMemoryAtIncident(healthyIncident))

    expect(report).toContain('claude')
    expect(report).not.toMatch(/secret-chat|private-app/)
  })

  it('omits a total whose commit is not fully known instead of understating it', async () => {
    const unreadable = proc(301, 300, 'node', 4)
    delete unreadable.privateMemory
    const mod = await samplerWithAgents(
      [300],
      [proc(200, 1, 'pwsh', 1), proc(300, 1, 'node', 8), unreadable]
    )

    const details = await mod.capturePtyTreeMemoryAtIncident(healthyIncident)

    expect(details).toMatchObject({
      ptyTreeMemoryPreGoneAgentMemoryMB: 12,
      ptyTreeMemoryPreGoneProgram1Name: 'node',
      ptyTreeMemoryPreGoneProgram1MemoryMB: 12
    })
    expect(details).not.toHaveProperty('ptyTreeMemoryPreGoneAgentCommitMB')
    expect(details).not.toHaveProperty('ptyTreeMemoryPreGoneProgram1CommitMB')
  })

  it('holds chat-only sweeps to the same hourly budget and headroom floor', async () => {
    useTerminals([])
    const mod = await samplerWithAgents([300], [proc(300, 1, 'claude', 1)])

    for (let i = 0; i <= 120; i += 1) {
      const t = 1_000 + i * 30_000
      const at = { platform: 'win32' as const, nowMs: t, monotonicMs: t }
      const sweeps = mocks.enumerateHostProcesses.mock.calls.length
      await mod.capturePtyTreeMemoryAtIncident({ ...at, hostDetails: exhaustedWindowsHost })
      expect(mocks.enumerateHostProcesses).toHaveBeenCalledTimes(sweeps)
      await mod.capturePtyTreeMemoryAtIncident({ ...at, hostDetails: healthyWindowsHost })
    }

    expect(mocks.enumerateHostProcesses).toHaveBeenCalledTimes(16)
  })
})
