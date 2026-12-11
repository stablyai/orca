import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../windows/windows-process-table'
import type {
  WorkerThreadChildEvent,
  WorkerThreadChildRequest
} from './worker-thread-child-process-protocol'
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
  events: WorkerThreadChildEvent[]
  send: (request: WorkerThreadChildRequest) => void
} {
  const listeners: ((request: WorkerThreadChildRequest) => void)[] = []
  const events: WorkerThreadChildEvent[] = []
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
    await new Promise((resolve) => setImmediate(resolve))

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
    await new Promise((resolve) => setImmediate(resolve))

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
