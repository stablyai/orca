import { createServer, connect, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ terminated: 0, released: 0 }))

vi.mock('../../windows/windows-job-object', () => ({
  windowsJobObjectApi: () => ({
    createKillOnCloseJob: () => ({}),
    assignProcessToJob: () => true,
    isProcessInJob: () => true,
    terminateJob: () => {
      calls.terminated += 1
      return true
    },
    releaseJob: () => {
      calls.released += 1
      return true
    }
  })
}))
vi.mock('../../windows/windows-process-table', () => ({
  readWindowsProcessCreationTime: () => null,
  readWindowsProcessIdentityTableFresh: async () => []
}))

import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { ProviderRelayWindowsJobs } from './provider-relay-windows-jobs'

type TestRelay = {
  stdoutEnded: boolean
  live: boolean
  attachedClientId: string | null
  closeRequested: boolean
  close: () => Promise<void>
}

afterEach(() => {
  vi.useRealTimers()
})

function makeRelay(overrides: Partial<TestRelay> = {}): TestRelay {
  return {
    stdoutEnded: true,
    live: false,
    attachedClientId: null,
    closeRequested: false,
    close: async () => {},
    ...overrides
  }
}

async function openSocketPair(): Promise<{
  serverSide: Socket
  clientSide: Socket
  closeAll: () => Promise<void>
}> {
  let serverSide: Socket | null = null
  const server = createServer((socket) => {
    serverSide = socket
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('expected a TCP address')
  }
  const connected = new Promise<void>((resolve) => server.once('connection', () => resolve()))
  const clientSide = connect(address.port, '127.0.0.1')
  await Promise.all([
    connected,
    new Promise<void>((resolve) => clientSide.once('connect', resolve))
  ])
  if (!serverSide) {
    throw new Error('expected server socket')
  }
  const accepted: Socket = serverSide
  return {
    serverSide: accepted,
    clientSide,
    closeAll: async () => {
      clientSide.destroy()
      accepted.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

async function retired(closeRequested: boolean): Promise<void> {
  calls.terminated = 0
  calls.released = 0
  const relay = makeRelay({ closeRequested })
  const jobs = new ProviderRelayWindowsJobs('win32', new Map([['r1', relay]]))
  const job = jobs.create()
  if (!job || job === 'unavailable') {
    throw new Error('expected a job')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise, child.pid and child.stdout.
  const managed = {
    exitPromise: Promise.resolve(),
    child: { pid: 7 }
  } as unknown as ManagedProviderProcess
  jobs.adopt('r1', job, managed, () => {})
  jobs.retire('r1')
  await managed.exitPromise
  await Promise.resolve()
}

describe('a retired Windows relay job', () => {
  // On macOS and Linux an agent's own exit reaps nothing; ending the job would kill a browser it opened.
  it('is released, not ended, when the agent exited on its own', async () => {
    await retired(false)
    expect([calls.released, calls.terminated]).toEqual([1, 0])
  })

  it('ends what the agent left when Orca stopped it', async () => {
    await retired(true)
    expect([calls.released, calls.terminated]).toEqual([0, 1])
  })
})

describe('a Windows agent that exited while no app was attached', () => {
  it('releases the job at the agent exit so a later daemon crash or stop cannot end its leftovers', async () => {
    calls.terminated = 0
    calls.released = 0
    const exit = Promise.withResolvers<void>()
    const relay = makeRelay({ live: true, closeRequested: false })
    const relays = new Map([['r1', relay]])
    const jobs = new ProviderRelayWindowsJobs('win32', relays)
    const job = jobs.create()
    if (!job || job === 'unavailable') {
      throw new Error('expected a job')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise, child.pid and child.stdout.
    const managed = {
      exitPromise: exit.promise,
      child: { pid: 7 }
    } as unknown as ManagedProviderProcess
    jobs.adopt('r1', job, managed, () => {})

    // Agent exits on its own with no app attached (no retire() call).
    relay.live = false
    exit.resolve()
    await exit.promise
    await Promise.resolve()

    // Already released before any daemon stop/crash; a later stop does not terminate or double-release.
    expect([calls.released, calls.terminated]).toEqual([1, 0])
    relays.clear()
    await jobs.dispose(Promise.resolve(), 100)
    expect([calls.released, calls.terminated]).toEqual([1, 0])
  })

  it('ends what it left at exit when Orca stopped the detached agent', async () => {
    calls.terminated = 0
    calls.released = 0
    const exit = Promise.withResolvers<void>()
    const relay = makeRelay({ live: true, closeRequested: true })
    const jobs = new ProviderRelayWindowsJobs('win32', new Map([['r1', relay]]))
    const job = jobs.create()
    if (!job || job === 'unavailable') {
      throw new Error('expected a job')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise, child.pid and child.stdout.
    const managed = {
      exitPromise: exit.promise,
      child: { pid: 7 }
    } as unknown as ManagedProviderProcess
    jobs.adopt('r1', job, managed, () => {})

    relay.live = false
    exit.resolve()
    await exit.promise
    await Promise.resolve()

    expect([calls.released, calls.terminated]).toEqual([0, 1])
  })
})

describe('post-exit stdout draining on Windows', () => {
  it('drains full output without truncation when stdout is paused past the output grace', async () => {
    calls.terminated = 0
    calls.released = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { serverSide, clientSide, closeAll } = await openSocketPair()
    try {
      const head = Buffer.alloc(1_024, 0x68)
      const tail = Buffer.alloc(120_044, 0x61)
      let received = 0
      let pausedOnce = false
      const firstChunk = Promise.withResolvers<void>()
      const ended = Promise.withResolvers<void>()
      clientSide.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (!pausedOnce) {
          pausedOnce = true
          clientSide.pause()
          firstChunk.resolve()
        }
      })
      clientSide.once('end', () => ended.resolve())

      const exit = Promise.withResolvers<void>()
      const relay = makeRelay({ live: true, stdoutEnded: false, closeRequested: false })
      const jobs = new ProviderRelayWindowsJobs('win32', new Map([['r1', relay]]))
      const job = jobs.create()
      if (!job || job === 'unavailable') {
        throw new Error('expected a job')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise, child.pid and child.stdout.
      const managed = {
        exitPromise: exit.promise,
        child: { pid: 7, stdout: clientSide }
      } as unknown as ManagedProviderProcess
      jobs.adopt('r1', job, managed, () => {})

      serverSide.write(head)
      await firstChunk.promise
      expect(clientSide.isPaused()).toBe(true)
      // Write the remaining output and close the write end while stdout is paused by backpressure.
      await new Promise<void>((resolve) => serverSide.end(tail, resolve))
      expect(received).toBe(head.length)

      // Agent exits while relay backpressure holds stdout paused well past the 5 s grace.
      relay.live = false
      exit.resolve()
      await exit.promise
      await Promise.resolve()
      expect([calls.released, calls.terminated]).toEqual([1, 0])

      vi.advanceTimersByTime(10_000)
      expect(clientSide.readableEnded).toBe(false)
      expect(clientSide.destroyed).toBe(false)

      // Resuming delivers every buffered byte intact before EOF.
      clientSide.resume()
      await ended.promise
      expect(received).toBe(head.length + tail.length)
    } finally {
      await closeAll()
    }
  })

  it('ends reading after unpaused silence when a leftover process holds stdout open', async () => {
    calls.terminated = 0
    calls.released = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { serverSide, clientSide, closeAll } = await openSocketPair()
    try {
      let received = ''
      const gotHello = Promise.withResolvers<void>()
      const ended = Promise.withResolvers<void>()
      clientSide.on('data', (chunk: Buffer) => {
        received += chunk.toString('utf8')
        if (received.includes('hello\n')) {
          gotHello.resolve()
        }
      })
      clientSide.once('end', () => ended.resolve())

      const exit = Promise.withResolvers<void>()
      const relay = makeRelay({ live: true, stdoutEnded: false, closeRequested: false })
      const jobs = new ProviderRelayWindowsJobs('win32', new Map([['r1', relay]]))
      const job = jobs.create()
      if (!job || job === 'unavailable') {
        throw new Error('expected a job')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise, child.pid and child.stdout.
      const managed = {
        exitPromise: exit.promise,
        child: { pid: 7, stdout: clientSide }
      } as unknown as ManagedProviderProcess
      jobs.adopt('r1', job, managed, () => {})

      // Leftover keeps the pipe write end open after the agent writes its last line and exits.
      serverSide.write('hello\n')
      await gotHello.promise
      relay.live = false
      exit.resolve()
      await exit.promise
      await Promise.resolve()

      expect([calls.released, calls.terminated]).toEqual([1, 0])
      vi.advanceTimersByTime(4_999)
      expect(clientSide.readableEnded).toBe(false)
      vi.advanceTimersByTime(1)
      await ended.promise
      expect(received).toBe('hello\n')
      expect(clientSide.destroyed).toBe(true)
      expect([calls.released, calls.terminated]).toEqual([1, 0])
    } finally {
      await closeAll()
    }
  })
})

describe('daemon shutdown order with ProviderRelayHost clear-first disposal', () => {
  it('releases instead of terminating a naturally exited agent even when relays are cleared first', async () => {
    calls.terminated = 0
    calls.released = 0
    const exit = Promise.withResolvers<void>()
    const relay = makeRelay({ live: true, stdoutEnded: false, closeRequested: false })
    const relays = new Map<string, TestRelay>()
    const jobs = new ProviderRelayWindowsJobs('win32', relays)
    const job = jobs.create()
    if (!job || job === 'unavailable') {
      throw new Error('expected a job')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise, child.pid and child.stdout.
    const managed = {
      exitPromise: exit.promise,
      child: { pid: 7 }
    } as unknown as ManagedProviderProcess

    // Mirror ProviderRelayHost.spawn(): adopt runs before relays.set(), then yields a microtask.
    jobs.adopt('r1', job, managed, () => {})
    relays.set('r1', relay)
    await Promise.resolve()

    // Agent exits naturally, then host.disposeOnce() clears relays BEFORE exitPromise.then runs.
    relay.live = false
    exit.resolve()
    relays.clear()
    await jobs.dispose(Promise.resolve(), 100)

    expect([calls.released, calls.terminated]).toEqual([1, 0])
  })

  it('still terminates a live agent when relays are cleared before disposal', async () => {
    calls.terminated = 0
    calls.released = 0
    const exit = Promise.withResolvers<void>()
    const relay = makeRelay({ live: true, stdoutEnded: false, closeRequested: false })
    const relays = new Map<string, TestRelay>()
    const jobs = new ProviderRelayWindowsJobs('win32', relays)
    const job = jobs.create()
    if (!job || job === 'unavailable') {
      throw new Error('expected a job')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise, child.pid and child.stdout.
    const managed = {
      exitPromise: exit.promise,
      child: { pid: 7 }
    } as unknown as ManagedProviderProcess

    jobs.adopt('r1', job, managed, () => {})
    relays.set('r1', relay)
    await Promise.resolve()

    relays.clear()
    await jobs.dispose(
      Promise.resolve().then(() => {
        relay.closeRequested = true
        relay.live = false
        exit.resolve()
      }),
      100
    )

    expect([calls.released, calls.terminated]).toEqual([0, 1])
  })

  it('cleans up active stdout watchers on shutdown without terminating a released job', async () => {
    calls.terminated = 0
    calls.released = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { serverSide, clientSide, closeAll } = await openSocketPair()
    try {
      clientSide.on('data', () => {})
      const exit = Promise.withResolvers<void>()
      const relay = makeRelay({ live: true, stdoutEnded: false, closeRequested: false })
      const relays = new Map([['r1', relay]])
      const jobs = new ProviderRelayWindowsJobs('win32', relays)
      const job = jobs.create()
      if (!job || job === 'unavailable') {
        throw new Error('expected a job')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise, child.pid and child.stdout.
      const managed = {
        exitPromise: exit.promise,
        child: { pid: 7, stdout: clientSide }
      } as unknown as ManagedProviderProcess
      jobs.adopt('r1', job, managed, () => {})

      relay.live = false
      exit.resolve()
      await exit.promise
      await Promise.resolve()
      expect([calls.released, calls.terminated]).toEqual([1, 0])
      expect(clientSide.listenerCount('pause')).toBe(1)

      // Host clears relays before disposing during the 5 s stdout grace.
      relays.clear()
      await jobs.dispose(Promise.resolve(), 100)
      expect([calls.released, calls.terminated]).toEqual([1, 0])
      expect(clientSide.listenerCount('pause')).toBe(0)
      expect(clientSide.listenerCount('resume')).toBe(0)
      vi.advanceTimersByTime(10_000)
      expect(clientSide.readableEnded).toBe(false)
      void serverSide
    } finally {
      await closeAll()
    }
  })
})
