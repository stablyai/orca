import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  spawnManagedProviderProcess,
  type ManagedProviderProcess
} from '../../../provider-process/managed-provider-process'
import { ProviderRelay } from '../provider-relay'
import { ProviderRelayHost } from '../provider-relay-host'

type SocketPair = { writer: Socket; reader: Socket; close: () => Promise<void> }

async function createSocketPair(): Promise<SocketPair> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('expected tcp address')
  }
  const accepted = new Promise<Socket>((resolve) => server.once('connection', resolve))
  const writer = connect(address.port, '127.0.0.1')
  const reader = await accepted
  await new Promise<void>((resolve) =>
    writer.readyState === 'open' ? resolve() : writer.once('connect', resolve)
  )
  return {
    writer,
    reader,
    close: async () => {
      writer.destroy()
      reader.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

type FakeChild = EventEmitter & {
  pid: number
  stdin: PassThrough
  stdout: PassThrough | Socket
  stderr: PassThrough | Socket
  connected: boolean
  killed: boolean
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  kill: () => boolean
}

function makeFakeChild(stdout: PassThrough | Socket, stderr: PassThrough | Socket): FakeChild {
  return Object.assign(new EventEmitter(), {
    pid: 4242,
    stdin: new PassThrough(),
    stdout,
    stderr,
    connected: false,
    killed: false,
    exitCode: null,
    signalCode: null,
    kill: () => true
  })
}

function spawnFakeManaged(
  stdout: PassThrough | Socket,
  stderr: PassThrough | Socket,
  options: { onStderrLine?: (line: string, cut: boolean) => boolean; onOutput?: () => void } = {}
): { managed: ManagedProviderProcess; child: FakeChild } {
  const child = makeFakeChild(stdout, stderr)
  const managed = spawnManagedProviderProcess(
    { command: 'fake-agent', args: [], cwd: process.cwd(), env: {} },
    {
      site: 'test-relay',
      allowHost: false,
      platform: 'win32',
      inheritedEnv: {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test child supplies ChildProcess stdio and EventEmitter surface.
      spawnImpl: () => child as unknown as ChildProcess,
      ...options
    }
  )
  return { managed, child }
}

type RelayFrame = { event?: string; payload?: Record<string, unknown> }

function parseFrames(buffer: string): RelayFrame[] {
  return buffer
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line): RelayFrame => JSON.parse(line))
}

describe('provider relay exit and inherited pipe lifetime', () => {
  let dir: string
  const cleanups: (() => Promise<void> | void)[] = []

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-pipe-lifetime-'))
  })

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
    rmSync(dir, { recursive: true, force: true })
  })

  // Announce exit without destroying inherited stdout, so a survivor never hits EPIPE.
  it('announces relayExit without destroying inherited stdout, and a survivor writing later hits no EPIPE', async () => {
    const pair = await createSocketPair()
    cleanups.push(() => pair.close())
    const stderr = new PassThrough()
    const { managed, child } = spawnFakeManaged(pair.reader, stderr)
    const relay = new ProviderRelay({
      relayId: 'r-no-epipe',
      chatKey: 'chat-1',
      managed,
      spoolPath: join(dir, 'r-no-epipe.ndjson'),
      postExitFlushMs: 40,
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())

    const clientSocket = new PassThrough()
    let rawFrames = ''
    clientSocket.on('data', (chunk: Buffer) => {
      rawFrames += chunk.toString('utf8')
    })
    await relay.attach('app-1', { socket: clientSocket }, 0)

    pair.writer.write('{"line":"before-exit"}\n')
    await vi.waitFor(() => expect(rawFrames).toContain('before-exit'))

    // Root exits while the surviving descendant still holds the stdout socket open.
    child.exitCode = 0
    child.emit('exit', 0, null)

    await vi.waitFor(() => expect(rawFrames).toContain('"relayExit"'), { timeout: 2_000 })
    expect(pair.reader.destroyed).toBe(false)
    expect(pair.reader.listenerCount('data')).toBe(0)

    const framesBeforeSurvivorWrites = parseFrames(rawFrames)
    expect(framesBeforeSurvivorWrites.some((frame) => frame.event === 'relayExit')).toBe(true)

    // Surviving descendant writes >128 KiB to inherited stdout after relayExit: no EPIPE, no deadlock.
    let writeError: Error | null = null
    pair.writer.on('error', (error) => {
      writeError = error
    })
    const chunk = Buffer.alloc(32 * 1024, 0x61)
    for (let i = 0; i < 6; i++) {
      await new Promise<void>((resolve, reject) =>
        pair.writer.write(chunk, (error) => (error ? reject(error) : resolve()))
      )
    }
    await vi.waitFor(() => expect(pair.reader.readableLength).toBe(0))

    expect(writeError).toBeNull()
    expect(pair.writer.destroyed).toBe(false)
    expect(pair.reader.destroyed).toBe(false)
    // Survivor bytes must not be published into the retired relay.
    expect(parseFrames(rawFrames).length).toBe(framesBeforeSurvivorWrites.length)
  })

  // Paused stdout under backpressure waits until resumed before flushing exit.
  it('never detaches paused stdout after root exit until backpressure clears', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] })
    try {
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      const { managed, child } = spawnFakeManaged(stdout, stderr)
      const relay = new ProviderRelay({
        relayId: 'r-paused-exit',
        chatKey: 'chat-paused',
        managed,
        spoolPath: join(dir, 'r-paused-exit.ndjson'),
        postExitFlushMs: 30,
        onSettled: () => {},
        onDetached: () => {}
      })
      cleanups.push(() => relay.dispose())

      const clientSocket = new PassThrough()
      let rawFrames = ''
      clientSocket.on('data', (chunk: Buffer) => {
        rawFrames += chunk.toString('utf8')
      })
      await relay.attach('app-1', { socket: clientSocket }, 0)

      // Exceed the 1 MiB spool memory cap to pause stdout.
      const bigLine = `${'x'.repeat(64 * 1024)}\n`
      for (let i = 0; i < 20; i++) {
        stdout.write(bigLine)
      }
      await vi.waitFor(() => expect(stdout.isPaused()).toBe(true))

      stdout.write('unread-tail-after-pause\n')
      child.exitCode = 0
      child.emit('exit', 0, null)

      // Advance well past postExitFlushMs while still paused: exit must NOT fire yet.
      await vi.advanceTimersByTimeAsync(120)
      expect(rawFrames).not.toContain('"relayExit"')

      // Acking resumes stdout, delivers the unread tail, and then announces relayExit.
      relay.ack(relay.info().nextSeq - 1)
      await vi.advanceTimersByTimeAsync(60)
      await vi.waitFor(() => expect(rawFrames).toContain('"relayExit"'))
      expect(rawFrames).toContain('unread-tail-after-pause')
    } finally {
      vi.useRealTimers()
    }
  })

  // Blocked replay: host.close keeps the relay until an active replay delivers relayExit.
  it('keeps the relay during a blocked replay until replay finishes and sends relayExit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      const { managed, child } = spawnFakeManaged(stdout, stderr)
      const host = new ProviderRelayHost({
        runtimeDir: dir,
        appVersion: '1.0.0',
        entryPath: null,
        platform: 'darwin',
        acceptsWork: () => true,
        onLiveCountChanged: () => {},
        log: () => {}
      })
      cleanups.push(() => host.dispose())
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects deterministic spawn/reaper for close-during-blocked-replay check.
      ;(host as unknown as { ready: Promise<unknown> }).ready = Promise.resolve({
        directory: join(dir, 'chat-relay'),
        spawn: () => managed,
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'exited',
          treeVerdict: 'exited'
        })
      })
      const spawned = await host.spawn(
        {
          command: process.execPath,
          args: [],
          cwd: dir,
          env: {},
          ownerExecutable: join(dir, 'orca-provider-exec')
        },
        'chat-blocked-replay'
      )
      if (!('relayId' in spawned)) {
        throw new Error('expected spawned relay')
      }
      const { relayId } = spawned

      // Buffer a line while detached so the next attach has a replay to perform.
      stdout.write(`replayed-line${'x'.repeat(64 * 1024)}\n`)
      await new Promise<void>((resolve) => setImmediate(resolve))

      let needDrain = true
      let releaseReplay = (): void => {}
      const slowSocket = new PassThrough({
        transform(chunk: Buffer, _encoding, done) {
          this.push(chunk)
          if (needDrain && chunk.includes('replayed-line')) {
            releaseReplay = done
          } else {
            done()
          }
        }
      })
      Object.defineProperty(slowSocket, 'writableNeedDrain', { get: () => needDrain })
      let rawFrames = ''
      slowSocket.on('data', (chunk: Buffer) => {
        rawFrames += chunk.toString('utf8')
      })
      const attaching = host.attach('app-1', { socket: slowSocket }, relayId, 0)
      await vi.waitFor(() => expect(rawFrames).toContain('replayed-line'))

      child.stdin.once('finish', () => {
        child.exitCode = 0
        child.emit('exit', 0, null)
        stdout.end()
      })
      // Close while replay is blocked on slowSocket drain: relay must NOT be removed before relayExit!
      const closing = host.close(relayId, undefined)
      await vi.advanceTimersByTimeAsync(5_500)
      await closing
      expect(host.liveCount).toBe(1)

      // Unblock replay drain: attach completes and delivers relayExit.
      needDrain = false
      releaseReplay()
      await attaching
      expect(rawFrames).toContain('"relayExit"')
    } finally {
      vi.useRealTimers()
    }
  })

  // A line already above the memory cap plus close allowance must not stall EOF and exit delivery.
  it.each([
    ['before the close', false],
    ['between the close and the exit', true]
  ])('closes after a line over the close allowance arrives %s', async (_when, duringClose) => {
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const { managed, child } = spawnFakeManaged(stdout, stderr)
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'darwin',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {}
    })
    cleanups.push(() => host.dispose())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects deterministic spawn/reaper for the large-line close-drain check.
    ;(host as unknown as { ready: Promise<unknown> }).ready = Promise.resolve({
      directory: join(dir, 'chat-relay'),
      spawn: () => managed,
      reaper: () => ({
        capture: async () => {},
        reap: async () => 'exited',
        treeVerdict: 'exited'
      })
    })
    const spawned = await host.spawn(
      {
        command: process.execPath,
        args: [],
        cwd: dir,
        env: {},
        ownerExecutable: join(dir, 'orca-provider-exec')
      },
      'chat-large-line-close'
    )
    if (!('relayId' in spawned)) {
      throw new Error('expected spawned relay')
    }
    const { relayId } = spawned

    const clientSocket = new PassThrough()
    let rawFrames = ''
    clientSocket.on('data', (chunk: Buffer) => {
      rawFrames += chunk.toString('utf8')
    })
    await host.attach('app-1', { socket: clientSocket }, relayId, 0)

    // One line above the 1 MiB cap and 2 MiB close allowance, below the 4 MiB line spill threshold.
    const writeLargeLine = async (): Promise<void> => {
      stdout.write(`${'x'.repeat(3 * 1024 * 1024 + 1024)}\n`)
      await vi.waitFor(() => expect(stdout.isPaused()).toBe(true))
      stdout.write('unread-tail-after-large-line\n')
    }
    if (!duringClose) {
      await writeLargeLine()
    }

    child.stdin.once('finish', async () => {
      if (duringClose) {
        await writeLargeLine()
      }
      child.exitCode = 0
      child.emit('exit', 0, null)
      stdout.end()
    })
    const closed = await host.close(relayId, undefined)
    expect(closed).toBe(true)
    expect(host.liveCount).toBe(0)
    await vi.waitFor(() => expect(rawFrames).toContain('unread-tail-after-large-line'))
    expect(rawFrames).toContain('"relayExit"')
  })
})
