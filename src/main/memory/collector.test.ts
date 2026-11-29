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
let helperBadExit: boolean
let appMetrics: AppProcessMetric[]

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
    getAppMetrics: () => appMetrics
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
      return { ...result, code: helperBadExit ? 1 : 0, stdout: footprints }
    }
    return { ...result, stdout: 'System-wide memory free percentage: 30%' }
  }
}))

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  exitListeners = process.listeners('exit')
  psTimeout = undefined
  helperBadExit = false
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

it('preserves measured app and daemon footprint without reporting unknown trees when ps times out', async () => {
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
  await vi.advanceTimersByTimeAsync(6_000)
  psTimeout.resolve()
  const snapshot = await pending
  expect(snapshot.processMemoryMetric).toBe('footprint')
  expect(snapshot.app.memory).toBe(13_631_488)
  expect(snapshot.app.other.cpu).toBe(0)
  expect(snapshot.worktrees).toEqual([])
  expect(snapshot.agentProcesses).toBeUndefined()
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
  const next = await collectMemorySnapshot(store)
  expect(next.app.other).toEqual({ cpu: 0, memory: 716_800 })
})

it('uses RSS after a renderer starts after capture and accepts a measured zero beforehand', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const latePid = process.pid + 8
  footprints = `${process.pid} ${5 * MB}\n${tabPid} 0\n${gpuPid} ${3 * MB}\n`
  const covered = await collectMemorySnapshot(store)
  expect(covered.processMemoryMetric).toBe('footprint')
  expect(covered.app.renderer.memory).toBe(0)

  appMetrics.push({ pid: latePid, type: 'Tab', memory: { workingSetSize: 360_000 } })
  ps += `${latePid} ${process.pid} 3 307200\n`
  const snapshot = await collectMemorySnapshot(store)
  expect(snapshot.processMemoryMetric).toBe('rss')
  expect(snapshot.app.renderer.memory).toBe(315_392_000)
  expect(snapshot.app.memory).toBe(317_030_400)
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

it('resets history on basis changes and restarts recovery after a missing observation', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const initial = await collectMemorySnapshot(store)
  expect(initial.app.history).toEqual([12_582_912])
  await vi.advanceTimersByTimeAsync(3_000)
  expect((await collectMemorySnapshot(store)).app.history).toEqual([12_582_912, 12_582_912])

  const take = async (seconds: number, badExit = false) => {
    helperBadExit = badExit
    await vi.advanceTimersByTimeAsync(seconds * 1_000)
    return collectMemorySnapshot(store)
  }
  const fallback = await take(15, true)
  expect(fallback.processMemoryMetric).toBe('rss')
  expect(fallback.app.history).toEqual([2_457_600])
  expect((await take(5)).processMemoryMetric).toBe('rss')
  expect((await take(7)).processMemoryMetric).toBe('rss')
  const interrupted = await take(14, true)
  expect(interrupted.app.history).toEqual([2_457_600, 2_457_600, 2_457_600, 2_457_600])
  expect((await take(5)).processMemoryMetric).toBe('rss')
  expect((await take(10)).processMemoryMetric).toBe('rss')
  expect((await take(12)).processMemoryMetric).toBe('rss')
  const recovered = await take(12)
  expect(recovered.processMemoryMetric).toBe('footprint')
  expect(recovered.app.history).toEqual([12_582_912])
})

it('uses RSS across Resources, the server ceiling and crash reports when a late child lacks footprint', async () => {
  const { collectMemorySnapshot } = await import('./collector')
  const { enumerateHostProcesses } = await import('./host-process-index')
  const { registerPty } = await import('./pty-registry')
  const { codexServerOwnMemory } =
    await import('../codex/app-server/shared-servers/codex-shared-server-memory-ceiling')
  const { notePreGoneHostMemorySample, preGonePtyTreeMemoryDetails } =
    await import('../crash-reporting/memory/pre-gone-pty-tree-memory')
  const { SYSTEM_MEMORY_KEY_PREFIX } =
    await import('../crash-reporting/memory/system-memory-details')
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
  ps += `${childPid} ${shellPid} 0 204800 codex\n`
  const fallback = await collectMemorySnapshot(store)
  expect(fallback.processMemoryMetric).toBe('rss')
  expect(fallback.app.memory).toBe(2_457_600)
  expect(fallback.worktrees[0]?.sessions).toHaveLength(1)
  expect(fallback.worktrees[0]?.sessions[0]?.memory).toBe(210_763_776)
  expect(fallback.totalMemory).toBe(213_221_376)

  const index = await enumerateHostProcesses({ withNames: true })
  expect(codexServerOwnMemory(index, shellPid)).toBe(210_763_776)

  notePreGoneHostMemorySample(
    {
      [`${SYSTEM_MEMORY_KEY_PREFIX}TotalMB`]: 16_384,
      [`${SYSTEM_MEMORY_KEY_PREFIX}FreeMB`]: 1_024
    },
    0,
    'darwin'
  )
  await vi.waitFor(() =>
    expect(preGonePtyTreeMemoryDetails(0)).toMatchObject({
      ptyTreeMemoryPreGoneMemoryMetric: 'rss',
      ptyTreeMemoryPreGoneMemoryMB: 201,
      ptyTreeMemoryPreGoneTop1MemoryMB: 200
    })
  )
})
