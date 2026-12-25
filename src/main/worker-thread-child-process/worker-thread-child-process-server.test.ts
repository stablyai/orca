import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../windows/windows-process-table'
import {
  resolveWorkerTreeKillArgs,
  type WorkerThreadChildEvent,
  type WorkerThreadServerEvent,
  type WorkerThreadChildRequest
} from './worker-thread-child-process-protocol'
import { WorkerThreadChildProcessHost } from './worker-thread-child-process'
import {
  serveWorkerThreadChildProcesses,
  type WorkerThreadChildPort
} from './worker-thread-child-process-server'
import { WorkerThreadChildProcess } from './worker-thread-child-stdin'

vi.mock('@orca/process-host', () => ({
  spawnProcess: vi.fn()
}))

vi.mock('../windows/windows-process-table', () => ({
  isWindowsProcessStartTimeAvailable: vi.fn(() => false),
  readWindowsProcessCreationTime: vi.fn((): number | null => null)
}))

const originalPlatform = process.platform

function createFakeChild(pid: number): ChildProcessWithoutNullStreams {
  const child = new EventEmitter()
  Object.assign(child, {
    pid,
    stdin: new EventEmitter(),
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    exitCode: null,
    signalCode: null,
    kill: vi.fn(() => true)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies every property read by serveWorkerThreadChildProcesses.
  return child as unknown as ChildProcessWithoutNullStreams
}

function createTestPort(): {
  port: WorkerThreadChildPort
  events: WorkerThreadServerEvent[]
  send: (request: WorkerThreadChildRequest) => void
} {
  const listeners: ((request: WorkerThreadChildRequest) => void)[] = []
  const events: WorkerThreadServerEvent[] = []
  return {
    port: {
      on: (_event, listener) => {
        listeners.push(listener)
      },
      postMessage: (event) => {
        events.push(event)
      }
    },
    events,
    send: (request) => {
      for (const listener of listeners) {
        listener(request)
      }
    }
  }
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.mocked(spawnProcess).mockReset()
  vi.mocked(isWindowsProcessStartTimeAvailable)
    .mockReset()
    .mockImplementation(() => false)
  vi.mocked(readWindowsProcessCreationTime)
    .mockReset()
    .mockImplementation(() => null)
})

describe('serveWorkerThreadChildProcesses Windows creation-time capture', () => {
  it('captures creationTimeMs in the worker at spawn and propagates it to main without re-reading on main', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const childPid = 42_420
    let currentCreationTime: number | null = 1_700_000_000_111
    vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
    vi.mocked(readWindowsProcessCreationTime).mockImplementation((pid) =>
      pid === childPid ? currentCreationTime : null
    )
    vi.mocked(spawnProcess).mockReturnValueOnce(createFakeChild(childPid))

    const { port, events, send } = createTestPort()
    serveWorkerThreadChildProcesses(port)
    send({ type: 'spawn', id: 1, spec: { program: 'git.exe', args: ['status'] } })
    await vi.waitFor(() => {
      expect(events.some((event) => event.type === 'spawn')).toBe(true)
    })

    const spawnEvent = events.find(
      (event): event is Extract<WorkerThreadChildEvent, { type: 'spawn' }> => event.type === 'spawn'
    )
    expect(spawnEvent).toEqual({
      type: 'spawn',
      id: 1,
      pid: childPid,
      creationTimeMs: 1_700_000_000_111
    })
    expect(vi.mocked(readWindowsProcessCreationTime)).toHaveBeenCalledTimes(1)

    // Even if the PID is recycled before main handles the spawn message, main stores the worker-captured creationTimeMs.
    currentCreationTime = 1_700_000_099_999
    vi.mocked(readWindowsProcessCreationTime).mockClear()
    const standIn = new WorkerThreadChildProcess(1, () => true)
    if (!spawnEvent) {
      throw new Error('expected spawn event')
    }
    standIn.receive(spawnEvent)
    expect(standIn.creationTimeMs).toBe(1_700_000_000_111)
    expect(vi.mocked(readWindowsProcessCreationTime)).not.toHaveBeenCalled()
  })

  it('propagates null when worker creation-time capture fails despite native support', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const childPid = 42_421
    vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
    vi.mocked(readWindowsProcessCreationTime).mockReturnValue(null)
    vi.mocked(spawnProcess).mockReturnValueOnce(createFakeChild(childPid))

    const { port, events, send } = createTestPort()
    serveWorkerThreadChildProcesses(port)
    send({ type: 'spawn', id: 2, spec: { program: 'git.exe', args: ['status'] } })
    await vi.waitFor(() => {
      expect(events.some((event) => event.type === 'spawn')).toBe(true)
    })

    const spawnEvent = events.find(
      (event): event is Extract<WorkerThreadChildEvent, { type: 'spawn' }> => event.type === 'spawn'
    )
    expect(spawnEvent).toEqual({
      type: 'spawn',
      id: 2,
      pid: childPid,
      creationTimeMs: null
    })

    const standIn = new WorkerThreadChildProcess(2, () => true)
    if (!spawnEvent) {
      throw new Error('expected spawn event')
    }
    standIn.receive(spawnEvent)
    expect(standIn.creationTimeMs).toBeNull()
  })

  it('omits creationTimeMs on non-Windows hosts', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    const childPid = 42_422
    vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(true)
    vi.mocked(readWindowsProcessCreationTime).mockReturnValue(1_700_000_000_222)
    vi.mocked(spawnProcess).mockReturnValueOnce(createFakeChild(childPid))

    const { port, events, send } = createTestPort()
    serveWorkerThreadChildProcesses(port)
    send({ type: 'spawn', id: 3, spec: { program: 'git', args: ['status'] } })
    await new Promise((resolve) => setImmediate(resolve))

    const spawnEvent = events.find(
      (event): event is Extract<WorkerThreadChildEvent, { type: 'spawn' }> => event.type === 'spawn'
    )
    expect(spawnEvent).toEqual({ type: 'spawn', id: 3, pid: childPid })
    expect(vi.mocked(readWindowsProcessCreationTime)).not.toHaveBeenCalled()
  })
})

const readRegistryHives = vi.hoisted(() => vi.fn())
const selectWindowsShell = vi.hoisted(() => vi.fn(() => ({ kind: 'shell', shell: 'cmd.exe' })))
vi.mock('../pty/environment/windows-environment-path', () => ({ readRegistryHives }))
vi.mock('../startup/shell-environment/windows-shell-path-hydration', () => ({ selectWindowsShell }))

it.each([10, 100])(
  'skips %i stale discoveries while live launches and selection proceed',
  async (count) => {
    selectWindowsShell.mockClear()
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.mocked(readWindowsProcessCreationTime).mockReturnValue(222)
    const { port, send, events } = createTestPort()
    serveWorkerThreadChildProcesses(port)
    const deadlineAt = Number.MAX_SAFE_INTEGER
    for (let id = 1; id <= count; id++) {
      if (id % 2) {
        send({ type: 'discover', id, deadlineAt: 0, query: { kind: 'registry' } })
      } else {
        send({ type: 'discover', id, deadlineAt, query: { kind: 'shell', shell: 'stale' } })
        send({ type: 'cancel-discover', id })
      }
    }
    const root = createFakeChild(900)
    vi.mocked(spawnProcess).mockReturnValueOnce(root).mockReturnValueOnce(createFakeChild(901))
    send({ type: 'spawn', id: 101, spec: { program: 'git.exe', args: [] } })
    const spec = { program: 'taskkill.exe', args: [], treeRoot: { pid: 900, id: 101 } }
    send({ type: 'spawn', id: 102, spec })
    send({ type: 'discover', id: 103, deadlineAt, query: { kind: 'shell', shell: 'cmd.exe' } })
    await vi.waitFor(() => expect(events.filter((e) => e.type !== 'launching')).toHaveLength(4))
    expect(events.filter((e) => e.type === 'launching').map((e) => e.id)).toEqual([101, 102])
    expect(events).toContainEqual(expect.objectContaining({ type: 'discovered', id: 103 }))
    expect(events.filter((e) => e.type === 'spawn').map((e) => e.id)).toEqual([101, 102])
    expect(readRegistryHives).not.toHaveBeenCalled()
    expect(selectWindowsShell).toHaveBeenCalledTimes(1)
    send({ type: 'spawn', id: 104, spec })
    Object.assign(root, { exitCode: 0 })
    root.emit('exit', 0, null)
    const native = { pid: 900, createdBefore: 222 }
    const replaced = { pid: 900, creationTimeMs: 111 }
    send({ type: 'spawn', id: 105, spec: { ...spec, treeRoot: native } })
    send({ type: 'spawn', id: 106, spec: { ...spec, treeRoot: replaced } })
    const errors = () => events.flatMap((e) => (e.type === 'spawn-error' ? [e.id] : []))
    await vi.waitFor(() => expect(errors()).toEqual([104, 105, 106]))
    expect(spawnProcess).toHaveBeenCalledTimes(2)
  }
)

it('filters mixed worker treeRoots at dequeue and rejects when no target survives', () => {
  expect(
    resolveWorkerTreeKillArgs(
      { args: ['/pid', '900', '/t', '/f'], treeRoots: [{ pid: 900, creationTimeMs: 111 }] },
      () => undefined,
      (pid) => (pid === 900 ? 111 : null)
    )
  ).toEqual({ args: ['/pid', '900', '/t', '/f'], droppedPids: [] })
  expect(
    resolveWorkerTreeKillArgs(
      {
        args: ['/pid', '900', '/pid', '901', '/t', '/f'],
        treeRoots: [
          { pid: 900, creationTimeMs: 111 },
          { pid: 901, creationTimeMs: 222 }
        ]
      },
      () => undefined,
      (pid) => (pid === 900 ? 999 : pid === 901 ? 222 : null)
    )
  ).toEqual({ args: ['/pid', '901', '/t', '/f'], droppedPids: [900] })
  const invalidSpecs = [
    { args: ['/t', '/f'], treeRoots: [] },
    { args: ['/pid', '900', '/t', '/f'], treeRoots: [{ pid: 900, creationTimeMs: 111 }] },
    { args: ['/pid', '900', '/t', '/f'], treeRoots: [{ pid: 900, creationTimeMs: 222 }] },
    { args: ['/pid', '900', '/t', '/f'], treeRoots: [{ pid: 900, creationTimeMs: undefined }] }
  ]
  for (const [index, spec] of invalidSpecs.entries()) {
    expect(() =>
      resolveWorkerTreeKillArgs(
        spec,
        () => undefined,
        () => (index === 1 ? 999 : index === 2 ? null : 111)
      )
    ).toThrow('Tree root identity changed')
  }
})

it('spawns taskkill for surviving mixed treeRoots and reports droppedTreeRootPids', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.mocked(readWindowsProcessCreationTime).mockImplementation((pid) =>
    pid === 900 ? null : pid === 901 ? 222 : null
  )
  vi.mocked(spawnProcess).mockReturnValueOnce(createFakeChild(999))
  const { port, send, events } = createTestPort()
  serveWorkerThreadChildProcesses(port)
  send({
    type: 'spawn',
    id: 201,
    spec: {
      program: 'taskkill.exe',
      args: ['/pid', '900', '/pid', '901', '/t', '/f'],
      treeRoots: [
        { pid: 900, creationTimeMs: 111 },
        { pid: 901, creationTimeMs: 222 }
      ]
    }
  })
  await vi.waitFor(() => expect(events.some((e) => e.type === 'spawn')).toBe(true))
  expect(spawnProcess).toHaveBeenCalledWith(
    expect.objectContaining({ args: ['/pid', '901', '/t', '/f'] }),
    undefined
  )
  expect(events.find((e) => e.type === 'spawn')).toEqual({
    type: 'spawn',
    id: 201,
    pid: 999,
    droppedTreeRootPids: [900]
  })
})

it('distinguishes confirmed non-creation from unknown launch outcome on worker exit', async () => {
  for (const launched of [false, true]) {
    const transport = Object.assign(new EventEmitter(), {
      postMessage: (request: WorkerThreadChildRequest) => {
        if (request.type === 'spawn') {
          queueMicrotask(() => {
            if (launched) {
              transport.emit('message', { type: 'launching', id: request.id })
            }
            transport.emit('exit', 1)
          })
        }
      },
      terminate: async () => 0,
      unref: () => {}
    })
    const host = new WorkerThreadChildProcessHost(() => transport)
    const ready = host.whenReady()
    transport.emit('message', { type: 'ready' })
    await ready
    const child = host.spawn({ program: 'probe.exe', args: [] })
    const seen: string[] = []
    let errorCode: string | undefined
    child.on('error', (error: NodeJS.ErrnoException) => {
      seen.push('error')
      errorCode = error.code
    })
    child.on('exit', () => seen.push('exit'))
    child.on('close', () => seen.push('close'))
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0))
    await new Promise((resolve) => setImmediate(resolve))
    expect(errorCode).toBe('ERR_ORCA_WORKER_CHILD_ABANDONED')
    expect(seen).toEqual(launched ? ['error'] : ['error', 'exit', 'close'])
  }
})

it('refuses a native tree root it cannot identify, unless this host reports no creation times at all', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const treeKill = async (supported: boolean, born: number | null): Promise<string[]> => {
    vi.mocked(isWindowsProcessStartTimeAvailable).mockReturnValue(supported)
    vi.mocked(readWindowsProcessCreationTime).mockReturnValue(born)
    vi.mocked(spawnProcess).mockReturnValueOnce(createFakeChild(901))
    const { port, events, send } = createTestPort()
    serveWorkerThreadChildProcesses(port)
    const treeRoot = { pid: 900, createdBefore: 222 }
    send({ type: 'spawn', id: 1, spec: { program: 'taskkill.exe', args: [], treeRoot } })
    await vi.waitFor(() =>
      expect(events.some((event) => event.type === 'spawn' || event.type === 'spawn-error')).toBe(
        true
      )
    )
    vi.mocked(spawnProcess).mockReset()
    return events.filter((event) => event.type !== 'launching').map((event) => event.type)
  }
  expect(await treeKill(false, null)).toEqual(['ready', 'spawn'])
  expect(await treeKill(true, null)).toEqual(['ready', 'spawn-error'])
  expect(await treeKill(true, 222)).toEqual(['ready', 'spawn-error'])
  expect(await treeKill(true, 221)).toEqual(['ready', 'spawn'])
})
