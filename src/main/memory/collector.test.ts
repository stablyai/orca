import { basename } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import type { AppProcessMetric } from '../../shared/app-lifecycle/app-environment'

const tabPid = process.pid + 1
const gpuPid = process.pid + 2
const daemonPid = process.pid + 3
const stalePid = process.pid + 4
const absentPid = process.pid + 5
const MB = 1024 ** 2
const store = { getRepo: () => undefined, getWorktreeMeta: () => undefined }
let exitListeners = process.listeners('exit')
let psTimeout: ReturnType<typeof Promise.withResolvers<void>> | undefined
let ps: string
let footprints: string
let appMetrics: AppProcessMetric[]
let browserRendererPids: ReadonlySet<number>
let readAppMetrics: () => AppProcessMetric[]

vi.mock(import('node:fs/promises'), async (importOriginal) => ({
  ...(await importOriginal()),
  access: () => Promise.resolve()
}))
vi.mock(import('node:os'), async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, default: { ...real.default, platform: () => 'darwin' } }
})
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  hasAppEnvironment: () => false,
  getAppEnvironment: () => ({
    getAppMetrics: () => readAppMetrics(),
    getBrowserRendererPids: () => browserRendererPids
  })
}))
vi.mock('@orca/process-host', () => ({
  runProcess: async (spec: ProcessSpec): Promise<ProcessResult> => {
    const result: ProcessResult = { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
    spec.onChildTerminated?.()
    if (spec.program === 'ps') {
      if (psTimeout) {
        await psTimeout.promise
        return { ...result, code: null, signal: 'SIGTERM', timedOut: true }
      }
      return { ...result, stdout: ps }
    }
    if (basename(spec.program) === 'orca-process-footprint') {
      return { ...result, stdout: footprints }
    }
    return { ...result, stdout: 'System-wide memory free percentage: 30%' }
  }
}))

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  exitListeners = process.listeners('exit')
  psTimeout = undefined
  readAppMetrics = () => appMetrics
  browserRendererPids = new Set()
  appMetrics = [
    { pid: process.pid, type: 'Browser', memory: { workingSetSize: 900 } },
    { pid: tabPid, type: 'Tab', memory: { workingSetSize: 800 } },
    { pid: tabPid, type: 'Tab', memory: { workingSetSize: 800 } },
    { pid: gpuPid, type: 'GPU', memory: { workingSetSize: 700 } }
  ]
  ps = `${process.pid} 1 2 900\n${tabPid} ${process.pid} 1 800\n${gpuPid} ${process.pid} 1 700\n`
  footprints = `${process.pid} ${5 * MB}\n${tabPid} ${4 * MB}\n${gpuPid} ${3 * MB}\n`
})

afterEach(() => {
  for (const listener of process.listeners('exit')) {
    if (!exitListeners.includes(listener)) {
      process.removeListener('exit', listener)
    }
  }
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('rejects an incomplete total when ps cannot attribute registered trees', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const { registerPty } = await import('./pty-registry')
  const { noteAgentProcessChat, registerAgentProcess } = await import('./agent-process-registry')
  const { setConnectedLocalDaemonPidReader } = await import('./local-daemon-pid')
  const shellPid = process.pid + 6
  const agentPid = process.pid + 7
  setConnectedLocalDaemonPidReader(() => daemonPid)
  registerPty({ ptyId: 'shell', pid: shellPid, worktreeId: null, sessionId: null, paneKey: null })
  registerAgentProcess(agentPid)
  noteAgentProcessChat(agentPid, 'agent-chat')
  footprints += `${daemonPid} ${MB}\n${shellPid} ${MB}\n${agentPid} ${MB}\n`
  psTimeout = Promise.withResolvers<void>()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const pending = collectMemorySnapshot(store)
  const rejected = expect(pending).rejects.toThrow('memory_snapshot_incomplete')
  await vi.advanceTimersByTimeAsync(6_000)
  psTimeout.resolve()
  await rejected
})

it('reports the measured app and terminal when another registered terminal has no PID', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const { registerPty } = await import('./pty-registry')
  const shellPid = process.pid + 6
  registerPty({ ptyId: 'adopted', pid: null, worktreeId: null, sessionId: null, paneKey: null })
  registerPty({ ptyId: 'shell', pid: shellPid, worktreeId: null, sessionId: null, paneKey: null })
  ps += `${shellPid} 1 0 1024\n`
  footprints += `${shellPid} ${MB}\n`

  const snapshot = await collectMemorySnapshot(store)
  expect(snapshot.app.memory).toBe(12_582_912)
  expect(snapshot.unattributedTerminalCount).toBe(1)
  expect(
    snapshot.worktrees.flatMap(({ sessions }) =>
      sessions.map(({ sessionId, memory }) => ({ sessionId, memory }))
    )
  ).toEqual([{ sessionId: 'shell', memory: 1_048_576 }])
  expect(snapshot.totalMemory).toBe(13_631_488)
})

it('uses RSS for the whole snapshot when the accounted daemon has no footprint', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const { setConnectedLocalDaemonPidReader } = await import('./local-daemon-pid')
  setConnectedLocalDaemonPidReader(() => daemonPid)
  ps += `${daemonPid} 1 7 61440\n`
  const snapshot = await collectMemorySnapshot(store)
  expect(snapshot.processMemoryMetric).toBe('rss')
  expect(snapshot.app.memory).toBe(65_372_160)
  expect(snapshot.app.other).toEqual({ cpu: 7, memory: 63_631_360 })

  setConnectedLocalDaemonPidReader(() => absentPid)
  await expect(collectMemorySnapshot(store)).rejects.toThrow('memory_snapshot_incomplete')
})

it('withholds footprint trends during resident fallback and resumes them when coverage returns', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const { registerPty } = await import('./pty-registry')
  const { noteAgentProcessChat, registerAgentProcess, setAgentProcessChatReader } =
    await import('./agent-process-registry')
  const { toPairedMemoryReply } = await import('./memory-snapshot-paired-reply')
  const worktreeId = 'repo::/fixture'
  const shellPid = process.pid + 6
  const agentPid = process.pid + 7
  const latePid = process.pid + 8
  registerPty({ ptyId: 'shell', pid: shellPid, worktreeId, sessionId: null, paneKey: null })
  registerAgentProcess(agentPid)
  noteAgentProcessChat(agentPid, 'chat')
  setAgentProcessChatReader(() => ({ worktreeId, agent: 'codex', name: null }))
  ps += `${shellPid} 1 0 1024\n${agentPid} 1 0 1024\n`
  footprints = `${process.pid} ${5 * MB}\n${tabPid} 0\n${gpuPid} ${3 * MB}\n${shellPid} ${2 * MB}\n${agentPid} ${MB}\n`
  const covered = await collectMemorySnapshot(store)
  expect(covered.processMemoryMetric).toBe('footprint')
  expect(covered.app.renderer.memory).toBe(0)
  expect(covered.worktrees[0]?.history).toEqual([3_145_728])
  expect(toPairedMemoryReply(covered).worktrees[0]?.history).toEqual([2_097_152])

  appMetrics.push({ pid: latePid, type: 'Tab', memory: { workingSetSize: 360_000 } })
  ps += `${latePid} ${process.pid} 3 307200\n`
  const snapshot = await collectMemorySnapshot(store)
  expect(snapshot.processMemoryMetric).toBe('rss')
  expect(snapshot.app.renderer.memory).toBe(315_392_000)
  expect(snapshot.app.memory).toBe(317_030_400)
  expect(snapshot.app.history).toEqual([])
  expect(snapshot.worktrees[0]?.history).toEqual([])
  expect(toPairedMemoryReply(snapshot).worktrees[0]?.history).toEqual([])

  appMetrics.pop()
  const next = await collectMemorySnapshot(store)
  expect(next.processMemoryMetric).toBe('footprint')
  expect(next.app.history).toEqual([8_388_608, 8_388_608])
  expect(next.worktrees[0]?.history).toEqual([3_145_728, 3_145_728])
  expect(toPairedMemoryReply(next).worktrees[0]?.history).toEqual([2_097_152, 2_097_152])
})

it('accounts for embedded browser renderers once and falls back as a whole when one lacks footprint', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const { toPairedMemoryReply } = await import('./memory-snapshot-paired-reply')
  const browserPid = process.pid + 6
  const agentPid = process.pid + 7
  const { registerAgentProcess, noteAgentProcessChat } = await import('./agent-process-registry')
  registerAgentProcess(agentPid)
  noteAgentProcessChat(agentPid, 'chat')
  ps += `${agentPid} 1 0 1024\n`
  footprints += `${agentPid} ${MB}\n`
  browserRendererPids = new Set([tabPid, browserPid])

  const covered = await collectMemorySnapshot(store)
  expect(covered.processMemoryMetric).toBe('footprint')
  expect(covered.app.memory).toBe(8_388_608)
  expect(covered.browserProcesses?.memory).toBe(4_194_304)
  expect(covered.totalMemory).toBe(13_631_488)
  expect(toPairedMemoryReply(covered).totalMemory).toBe(12_582_912)

  appMetrics.push({ pid: browserPid, type: 'Tab' })
  ps += `${browserPid} ${process.pid} 0 1024\n`
  const fallback = await collectMemorySnapshot(store)
  expect(fallback.processMemoryMetric).toBe('rss')
  expect(fallback.app.memory).toBe(1_638_400)
  expect(fallback.browserProcesses?.memory).toBe(1_867_776)
  expect(fallback.totalMemory).toBe(4_554_752)
  expect(toPairedMemoryReply(fallback).totalMemory).toBe(3_506_176)
})

it('excludes a disconnected daemon from macOS resources while preserving known identity and other platforms', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const {
    getKnownLocalDaemonPid,
    resolveAccountedDaemonPid,
    setConnectedLocalDaemonPidReader,
    setKnownLocalDaemonPidReader,
    setLocalDaemonPidReader
  } = await import('./local-daemon-pid')
  let connectedPid: number | null = daemonPid
  setConnectedLocalDaemonPidReader(() => connectedPid)
  setKnownLocalDaemonPidReader(() => daemonPid)
  setLocalDaemonPidReader(() => stalePid)
  footprints += `${daemonPid} ${MB}\n${stalePid} ${9 * MB}\n`
  ps += `${daemonPid} 1 3 1024\n${stalePid} 1 5 9216\n`
  const snapshot = await collectMemorySnapshot(store)
  expect(snapshot.app.other).toEqual({ cpu: 3, memory: 4_194_304 })

  connectedPid = null
  const disconnected = await collectMemorySnapshot(store)
  expect(disconnected.app.other).toEqual({ cpu: 0, memory: 3_145_728 })
  expect(getKnownLocalDaemonPid()).toBe(daemonPid)
  expect(resolveAccountedDaemonPid('linux')).toBe(stalePid)
  expect(resolveAccountedDaemonPid('win32')).toBe(stalePid)
})

it('settles both history basis changes using monotonic elapsed time', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const initial = await collectMemorySnapshot(store)
  expect(initial.app.history).toEqual([12_582_912])

  const take = async (seconds: number) => {
    await vi.advanceTimersByTimeAsync(seconds * 1_000)
    return collectMemorySnapshot(store)
  }
  vi.setSystemTime(Date.now() + 3_600_000)
  const wallStep = await collectMemorySnapshot(store)
  expect(wallStep.processMemoryMetric).toBe('rss')
  expect(wallStep.app.history).toEqual([])
  const refreshed = await take(3)
  expect(refreshed.processMemoryMetric).toBe('footprint')
  expect(refreshed.app.history).toEqual([12_582_912, 12_582_912])

  const fullCapture = footprints
  footprints = `${process.pid} ${5 * MB}\n`
  const firstMiss = await take(3)
  expect(firstMiss.app.history).toEqual([])
  const secondMiss = await take(15)
  expect(secondMiss.app.history).toEqual([])
  const fallback = await take(20)
  expect(fallback.processMemoryMetric).toBe('rss')
  expect(fallback.app.history).toEqual([2_457_600])

  footprints = fullCapture
  expect((await take(5)).processMemoryMetric).toBe('rss')
  expect((await take(15)).processMemoryMetric).toBe('rss')
  footprints = `${process.pid} ${5 * MB}\n`
  expect((await take(15)).processMemoryMetric).toBe('rss')
  footprints = fullCapture
  expect((await take(5)).processMemoryMetric).toBe('rss')
  expect((await take(15)).processMemoryMetric).toBe('rss')
  const recovered = await take(20)
  expect(recovered.processMemoryMetric).toBe('footprint')
  expect(recovered.app.history).toEqual([12_582_912])
})

it('uses RSS for a late terminal child and rejects its unknown RSS', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const { registerPty } = await import('./pty-registry')
  const shellPid = process.pid + 6
  const childPid = process.pid + 7
  registerPty({ ptyId: 'shell', pid: shellPid, worktreeId: null, sessionId: null, paneKey: null })
  ps += `${shellPid} 1 0 1024 sh\n${absentPid} 1 0 512 unrelated\n`
  footprints += `${shellPid} 0\n`

  const measured = await collectMemorySnapshot(store)
  expect(measured.processMemoryMetric).toBe('footprint')
  expect(measured.totalMemory).toBe(12_582_912)

  registerPty({
    ptyId: 'unsampled',
    pid: process.pid + 9,
    worktreeId: null,
    sessionId: null,
    paneKey: null
  })
  const existingRows = ps
  ps += `${childPid} ${shellPid} 0 204800 codex\n`
  const fallback = await collectMemorySnapshot(store)
  expect(fallback.processMemoryMetric).toBe('rss')
  expect(fallback.app.memory).toBe(2_457_600)
  expect(fallback.worktrees[0]?.sessions).toHaveLength(1)
  expect(fallback.worktrees[0]?.sessions[0]?.memory).toBe(210_763_776)
  expect(fallback.totalMemory).toBe(213_221_376)

  ps = `${existingRows}${childPid} ${shellPid} 0 - codex\n`
  await expect(collectMemorySnapshot(store)).rejects.toThrow('memory_snapshot_incomplete')
})

it('keeps a measured resident zero and rejects an app reading with no resident source', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  footprints = `${process.pid} ${5 * MB}\n`
  ps = `${process.pid} 1 2 900\n${tabPid} ${process.pid} 1 0\n${gpuPid} ${process.pid} 1 700\n`
  expect((await collectMemorySnapshot(store)).app.renderer.memory).toBe(0)

  ps = `${process.pid} 1 2 900\n${tabPid} ${process.pid} 1 -\n${gpuPid} ${process.pid} 1 700\n`
  appMetrics[1] = { pid: tabPid, type: 'Tab' }
  await expect(collectMemorySnapshot(store)).rejects.toThrow('memory_snapshot_incomplete')
})

it('withdraws the Resources reading on failure and resumes with the next complete sample', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const { collectResourceMemorySnapshot } = await import('./resource-memory-snapshot')
  const previous = await collectResourceMemorySnapshot(store)
  expect(previous?.totalMemory).toBe(12_582_912)

  readAppMetrics = () => {
    throw new Error('metrics unavailable')
  }
  await expect(collectResourceMemorySnapshot(store)).resolves.toBeNull()
  await expect(collectMemorySnapshot(store)).rejects.toThrow('metrics unavailable')

  readAppMetrics = () => appMetrics
  const recovered = await collectResourceMemorySnapshot(store)
  expect(recovered?.app.history).toEqual([12_582_912, 12_582_912])
})

it('keeps the earlier crash sample when a process in the tree has unknown RSS', async () => {
  const { notePreGoneHostMemorySample, preGonePtyTreeMemoryDetails } =
    await import('../crash-reporting/memory/pre-gone-pty-tree-memory')
  const { SYSTEM_MEMORY_KEY_PREFIX } =
    await import('../crash-reporting/memory/system-memory-details')
  const { registerPty } = await import('./pty-registry')
  const shellPid = process.pid + 6
  const childPid = process.pid + 7
  registerPty({ ptyId: 'shell', pid: shellPid, worktreeId: null, sessionId: null, paneKey: null })
  const existingRows = ps
  ps = `${existingRows}${shellPid} 1 0 1024 sh\n${childPid} ${shellPid} 0 204800 codex\n`
  notePreGoneHostMemorySample(
    {
      [`${SYSTEM_MEMORY_KEY_PREFIX}TotalMB`]: 16_384,
      [`${SYSTEM_MEMORY_KEY_PREFIX}FreeMB`]: 1_024
    },
    0,
    'darwin',
    0
  )
  await vi.waitFor(() =>
    expect(preGonePtyTreeMemoryDetails(0)).toMatchObject({
      ptyTreeMemoryPreGoneMemoryMetric: 'rss',
      ptyTreeMemoryPreGoneMemoryMB: 201,
      ptyTreeMemoryPreGoneTop1MemoryMB: 200
    })
  )
  await vi.advanceTimersByTimeAsync(60_000)
  ps = `${existingRows}${shellPid} 1 0 1024 sh\n${childPid} ${shellPid} 0 - codex\n`
  notePreGoneHostMemorySample(
    {
      [`${SYSTEM_MEMORY_KEY_PREFIX}TotalMB`]: 16_384,
      [`${SYSTEM_MEMORY_KEY_PREFIX}FreeMB`]: 512
    },
    60_000,
    'darwin',
    60_000
  )
  await vi.advanceTimersByTimeAsync(0)
  expect(preGonePtyTreeMemoryDetails(60_000)).toMatchObject({
    ptyTreeMemoryPreGoneSampleAgeMs: 60_000,
    ptyTreeMemoryPreGoneMemoryMB: 201
  })
})
