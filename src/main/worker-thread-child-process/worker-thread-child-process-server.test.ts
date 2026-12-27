import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../windows/windows-process-table'
import {
  resolveWorkerTreeKillArgs,
  type WorkerThreadServerEvent,
  type WorkerThreadChildRequest
} from './worker-thread-child-process-protocol'
import { WorkerThreadChildProcessHost } from './worker-thread-child-process'
import {
  serveWorkerThreadChildProcesses,
  type WorkerThreadChildPort
} from './worker-thread-child-process-server'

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
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.mocked(spawnProcess).mockReset()
  vi.mocked(isWindowsProcessStartTimeAvailable)
    .mockReset()
    .mockImplementation(() => false)
  vi.mocked(readWindowsProcessCreationTime)
    .mockReset()
    .mockImplementation(() => null)
})

const readRegistryHives = vi.hoisted(() => vi.fn())
const selectWindowsShell = vi.hoisted(() => vi.fn(() => ({ kind: 'shell', shell: 'cmd.exe' })))
vi.mock('../pty/environment/windows-environment-path', () => ({ readRegistryHives }))
vi.mock('../shell-environment/windows-shell-path-hydration', () => ({ selectWindowsShell }))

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

it('kills a child past its run limit, but not one whose exit a blocked launch held back', async () => {
  const start = async (): Promise<{
    child: ChildProcessWithoutNullStreams
    events: WorkerThreadServerEvent[]
  }> => {
    const child = createFakeChild(901)
    vi.mocked(spawnProcess).mockReturnValueOnce(child)
    const { port, events, send } = createTestPort()
    serveWorkerThreadChildProcesses(port)
    send({ type: 'spawn', id: 1, spec: { program: '/bin/ssh', args: [], runTimeoutMs: 5_000 } })
    await vi.waitFor(() => expect(events.some((event) => event.type === 'spawn')).toBe(true))
    return { child, events }
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const hung = await start()
  const exited = await start()

  vi.advanceTimersByTime(5_000)
  Object.assign(exited.child, { exitCode: 0 })
  exited.child.emit('exit', 0, null)
  await new Promise((resolve) => setImmediate(resolve))

  expect(hung.child.kill).toHaveBeenCalledOnce()
  expect(exited.child.kill).not.toHaveBeenCalled()
  expect(exited.events.at(-1)).toEqual({ type: 'exit', id: 1, code: 0, signal: null })
})
