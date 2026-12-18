import { randomUUID } from 'node:crypto'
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
import { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import { relayedManagedProcess } from '../../../provider-relay/relayed-managed-process'
import type { ProviderRelayChannel } from '../../../provider-relay/provider-relay-channel'
import { spawnSuspendedChildInJob } from '../../../windows/windows-job-suspended-child'
import type { WindowsJobObjectApi } from '../../../windows/windows-job-object'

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

  // Requirement 2a: announce exit without destroying inherited stdout, so a survivor never hits EPIPE.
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

  // Requirement 2b: post-exit flush resets on arriving data and survives an event-loop stall > timeout.
  it('does not drop OS-buffered tail bytes when the event loop stalls past the flush timeout', async () => {
    const pair = await createSocketPair()
    cleanups.push(() => pair.close())
    const stderr = new PassThrough()
    const { managed, child } = spawnFakeManaged(pair.reader, stderr)
    const relay = new ProviderRelay({
      relayId: 'r-stall',
      chatKey: 'chat-stall',
      managed,
      spoolPath: join(dir, 'r-stall.ndjson'),
      postExitFlushMs: 50,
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

    pair.writer.write('head\n')
    await vi.waitFor(() => expect(rawFrames).toContain('"head"'))

    // Root exits, tail bytes land in the OS socket buffer, and the event loop stalls 3x the flush window.
    child.exitCode = 0
    child.emit('exit', 0, null)
    pair.writer.write('tail\n')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 180)

    await vi.waitFor(() => expect(rawFrames).toContain('"relayExit"'), { timeout: 2_000 })
    const frames = parseFrames(rawFrames)
    const lines = frames
      .filter((frame) => frame.event === 'relayData')
      .map((frame) => frame.payload?.line)
    expect(lines).toEqual(['head', 'tail'])
  })

  // Requirement 2c: paused stdout under backpressure waits until resumed before flushing exit.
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

  // Requirement 3: after retirement, detach inherited stderr and stdout activity callbacks —
  // 0 callbacks, 0 decoding at N and 10N departed owners.
  it.each([100, 1_000])(
    'detaches inherited stderr and stdout callbacks after retirement with zero work across %i departed owners',
    async (count) => {
      let postRetirementCallbacks = 0
      const openStreams: { stdout: PassThrough; stderr: PassThrough }[] = []
      const retiredManaged: ManagedProviderProcess[] = []

      for (let i = 0; i < count; i++) {
        const stdout = new PassThrough()
        const stderr = new PassThrough()
        let retired = false
        const { managed, child } = spawnFakeManaged(stdout, stderr, {
          onStderrLine: () => {
            if (retired) {
              postRetirementCallbacks += 1
            }
            return false
          },
          onOutput: () => {
            if (retired) {
              postRetirementCallbacks += 1
            }
          }
        })
        const relay = new ProviderRelay({
          relayId: `r-dep-${i}`,
          chatKey: `chat-${i}`,
          managed,
          spoolPath: join(dir, `r-dep-${i}.ndjson`),
          postExitFlushMs: 10,
          onSettled: () => {},
          onDetached: () => {}
        })
        stderr.write(`before-exit-${i}\n`)
        child.exitCode = 0
        child.emit('exit', 0, null)
        // Flush microtask so observeReaderOutput attaches before testing detachment.
        await Promise.resolve()
        await relay.dispose()
        retired = true
        openStreams.push({ stdout, stderr })
        retiredManaged.push(managed)
      }

      // Every departed stdout/stderr stream has 0 data/end listeners and no UTF-8 decoder.
      let remainingListeners = 0
      for (const { stdout, stderr } of openStreams) {
        remainingListeners +=
          stdout.listenerCount('data') +
          stdout.listenerCount('end') +
          stderr.listenerCount('data') +
          stderr.listenerCount('end')
      }
      expect(remainingListeners).toBe(0)

      // Surviving descendants write 100 chunks each to BOTH stdout and stderr after retirement.
      const outChunk = Buffer.from('survivor-stdout-line\n')
      const errChunk = Buffer.from('survivor-stderr-line\n')
      for (const { stdout, stderr } of openStreams) {
        for (let c = 0; c < 100; c++) {
          stdout.write(outChunk)
          stderr.write(errChunk)
        }
      }
      await new Promise((resolve) => setImmediate(resolve))

      expect(postRetirementCallbacks).toBe(0)
      expect(retiredManaged[0]?.stderrTail()).toBe('before-exit-0\n')
      expect(retiredManaged[count - 1]?.stderrTail()).toBe(`before-exit-${count - 1}\n`)
      expect(retiredManaged[0]?.stderrTail()).not.toContain('survivor-stderr-line')
    }
  )

  // Requirement 3 (SuspendedJobChild): detachInheritedStream removes close listeners so open
  // inherited stdout/stderr sockets retain no child/managed/relay graph and never EPIPE survivors.
  it('detaches SuspendedJobChild socket close listeners without destroying open inherited sockets', async () => {
    const pipePrefix =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\orca-test-suspended-${process.pid}-${randomUUID()}`
        : join(dir, 'suspended')
    const servers = await Promise.all(
      [0, 1, 2].map(async (slot) => {
        const pipePath = `${pipePrefix}-${slot}`
        const server = createServer()
        await new Promise<void>((resolve) => server.listen(pipePath, resolve))
        const accepted = new Promise<Socket>((resolve) => server.once('connection', resolve))
        cleanups.push(async () => {
          await new Promise<void>((resolve) => server.close(() => resolve()))
        })
        return { server, accepted }
      })
    )
    const exitHook: { fn: ((code: number, releasedAtMs?: number) => void) | null } = { fn: null }
    const api: WindowsJobObjectApi = {
      createKillOnCloseJob: () => ({}),
      assignProcessToJob: () => true,
      isProcessInJob: () => true,
      terminateJob: () => true,
      releaseJob: () => true,
      spawnSuspendedInJob: (_job, _file, _cmd, _cwd, _env, _path, _prefix, onExit) => {
        exitHook.fn = onExit
        return { ok: true, pid: 7777, process: {}, brokeAway: true, assigned: true }
      },
      resumeSpawned: () => true,
      terminateSpawned: () => true
    }
    const spawned = spawnSuspendedChildInJob(
      api,
      {},
      { program: 'node', args: [], cwd: dir, env: {} },
      { pipePrefix }
    )
    expect(spawned).not.toBeNull()
    const [stdinPeer, stdoutPeer, stderrPeer] = await Promise.all(servers.map((s) => s.accepted))
    cleanups.push(() => {
      stdinPeer.destroy()
      stdoutPeer.destroy()
      stderrPeer.destroy()
    })

    const managed = spawnManagedProviderProcess(
      { command: 'node', args: [], cwd: dir, env: {} },
      {
        site: 'test-suspended',
        allowHost: false,
        platform: 'win32',
        inheritedEnv: {},
        spawnImpl: () => spawned!.child
      }
    )
    const relay = new ProviderRelay({
      relayId: 'r-suspended',
      chatKey: 'chat-suspended',
      managed,
      spoolPath: join(dir, 'r-suspended.ndjson'),
      postExitFlushMs: 30,
      onSettled: () => {},
      onDetached: () => {}
    })
    cleanups.push(() => relay.dispose())

    stdoutPeer.write('from-root\n')
    stderrPeer.write('root-err\n')
    await vi.waitFor(() => expect(managed.stderrTail()).toBe('root-err\n'))

    // Ending write-only allowHalfOpen stdin destroys the socket on finish so Windows pipes deliver EOF.
    const stdinEnded = new Promise<void>((resolve) => stdinPeer.once('end', resolve))
    managed.child.stdin.end()
    await stdinEnded
    expect(managed.child.stdin.destroyed).toBe(true)

    // Root exits while surviving descendants still hold stdoutPeer and stderrPeer open.
    expect(spawned!.handleReleasedAtMs()).toBeNull()
    exitHook.fn?.(0, 12_345)
    expect(spawned!.handleReleasedAtMs()).toBe(12_345)
    await vi.waitFor(() => expect(relay.stdoutEnded).toBe(true), { timeout: 2_000 })
    await relay.dispose()

    const stdout = managed.child.stdout
    const stderr = managed.child.stderr
    expect(stdout.destroyed).toBe(false)
    expect(stderr.destroyed).toBe(false)
    expect(stdout.listenerCount('close')).toBe(0)
    expect(stderr.listenerCount('close')).toBe(0)
    expect(stdout.listenerCount('data')).toBe(0)
    expect(stderr.listenerCount('data')).toBe(0)

    // Surviving descendant writes to BOTH inherited pipes after retirement: no EPIPE, frozen stderrTail.
    let peerError: Error | null = null
    stdoutPeer.on('error', (error) => {
      peerError = error
    })
    stderrPeer.on('error', (error) => {
      peerError = error
    })
    await Promise.all([
      new Promise<void>((resolve, reject) =>
        stdoutPeer.write('later-stdout\n', (error) => (error ? reject(error) : resolve()))
      ),
      new Promise<void>((resolve, reject) =>
        stderrPeer.write('later-stderr\n', (error) => (error ? reject(error) : resolve()))
      )
    ])
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(peerError).toBeNull()
    expect(managed.stderrTail()).toBe('root-err\n')

    // When the surviving descendant eventually exits and closes its pipes, the reader sockets close too.
    stdoutPeer.end()
    stderrPeer.end()
    await vi.waitFor(() => {
      expect(stdout.destroyed).toBe(true)
      expect(stderr.destroyed).toBe(true)
    })
  })

  // Requirement 4: ProviderRelayHost.close() with paused stdout drains unread output & sends relayExit
  // before removing the relay, so relayedManagedProcess.close() resolves immediately as 'exited'.
  it('drains paused stdout and delivers relayExit before host.close removes the relay', async () => {
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const { managed, child } = spawnFakeManaged(stdout, stderr)
    // Simulate Windows unsupervised close: root exits before stdout reaches EOF.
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

    // Inject our fake managed process via host's prepare seam.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects deterministic spawn/reaper for ProviderRelayHost.close ordering.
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
      'chat-close-paused'
    )
    if (!('relayId' in spawned)) {
      throw new Error('expected spawned relay')
    }
    const { relayId } = spawned

    // Wire a real RelayedProviderChild + relayedManagedProcess to the host.
    const streamSocket = new PassThrough()
    const receivedLines: string[] = []
    let sink: {
      line: (
        event: 'relayData' | 'relayPending' | 'relayInitialize' | 'relayKept',
        seq: number,
        line: string
      ) => void
      exit: (exit: { code: number | null; signal: string | null; stderrTail?: string }) => void
      ackWanted: (seq: number) => void
      disconnected: () => void
    } | null = null
    let streamBuf = ''
    streamSocket.on('data', (chunk: Buffer) => {
      streamBuf += chunk.toString('utf8')
      const parts = streamBuf.split('\n')
      streamBuf = parts.pop() ?? ''
      for (const part of parts) {
        if (!part.trim()) {
          continue
        }
        const event: {
          event?: string
          payload?: {
            seq?: number
            line?: string
            code?: number | null
            signal?: string | null
            stderrTail?: string
          }
        } = JSON.parse(part)
        if (event.event === 'relayData' && typeof event.payload?.line === 'string') {
          sink?.line('relayData', event.payload.seq ?? 0, event.payload.line)
        } else if (event.event === 'relayExit') {
          sink?.exit({
            code: event.payload?.code ?? null,
            signal: event.payload?.signal ?? null,
            stderrTail: event.payload?.stderrTail
          })
        }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal channel adapter bridging RelayedProviderChild to ProviderRelayHost.
    const channel = {
      bind: (_id: string, nextSink: typeof sink) => {
        sink = nextSink
        return () => {
          sink = null
        }
      },
      attach: (id: string, fromSeq: number) =>
        host.attach('app-1', { socket: streamSocket }, id, fromSeq),
      ack: () => Promise.resolve({}),
      scheduleAck: () => () => {},
      close: (id: string, grace?: 'brief') => host.close(id, grace),
      detach: (id: string) => host.detach('app-1', id),
      write: (id: string, data: string) => {
        host.write('app-1', id, data)
        return Promise.resolve({})
      }
    } as unknown as ProviderRelayChannel

    const relayedChild = new RelayedProviderChild({
      channel,
      relayId,
      pid: 4242,
      policy: () => ({ idleStopMs: null, markers: [] })
    })
    relayedChild.stdout.on('data', (chunk: Buffer) => {
      receivedLines.push(chunk.toString('utf8'))
    })
    await relayedChild.start(0)
    const relayedManaged = relayedManagedProcess(relayedChild)

    // Saturate the 1 MiB spool memory cap without acking so daemon stdout pauses under backpressure.
    const bigLine = `${'p'.repeat(64 * 1024)}\n`
    for (let i = 0; i < 20; i++) {
      stdout.write(bigLine)
    }
    await vi.waitFor(() => expect(stdout.isPaused()).toBe(true))

    // Write unread output that sits behind the paused stdout, then close the agent.
    stdout.write('final-unread-before-close\n')
    // When stdin ends on close, root exits immediately and closes stdout shortly after.
    child.stdin.once('finish', () => {
      child.exitCode = 0
      child.emit('exit', 0, null)
      stdout.end()
    })

    const result = await relayedManaged.close()

    expect(result).toEqual({ root: 'exited', tree: 'exited' })
    expect(receivedLines.join('')).toContain('final-unread-before-close')
    expect(host.liveCount).toBe(0)
  })

  // Requirement 4 (blocked replay): host.close keeps the relay until an active replay delivers relayExit.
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
      stdout.write('replayed-line\n')
      await new Promise<void>((resolve) => setImmediate(resolve))

      const slowSocket = new PassThrough()
      let needDrain = true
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
      slowSocket.emit('drain')
      await attaching
      expect(rawFrames).toContain('"relayExit"')
    } finally {
      vi.useRealTimers()
    }
  })

  // Audit/perf-scan regression: close timeout restores spool backpressure and bounds close-drain
  // admission so a retained relay with continued descendant output cannot grow to 64 MiB.
  it('restores spool backpressure after close timeout and bounds retained output across a 64 MiB burst', async () => {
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects deterministic spawn/reaper for close-drain memory bound check.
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
        'chat-close-memory-bound'
      )
      if (!('relayId' in spawned)) {
        throw new Error('expected spawned relay')
      }
      const { relayId } = spawned

      // Attach with a blocked replay after saturating the 1 MiB spool memory cap.
      const chunk64k = `${'m'.repeat(64 * 1024 - 1)}\n`
      const slowSocket = new PassThrough()
      let needDrain = true
      Object.defineProperty(slowSocket, 'writableNeedDrain', { get: () => needDrain })
      let rawFrames = ''
      slowSocket.on('data', (chunk: Buffer) => {
        rawFrames += chunk.toString('utf8')
      })
      // Seed one line detached so attach enters replay mode and blocks on slowSocket drain.
      stdout.write('seed-line\n')
      await new Promise<void>((resolve) => setImmediate(resolve))
      const attaching = host.attach('app-1', { socket: slowSocket }, relayId, 0)
      await vi.waitFor(() => expect(rawFrames).toContain('seed-line'))

      for (let i = 0; i < 20; i++) {
        stdout.write(chunk64k)
      }
      await vi.waitFor(() => expect(stdout.isPaused()).toBe(true))

      // Root exits naturally while a descendant keeps stdout open; close times out and retains relay.
      child.exitCode = 0
      child.emit('exit', 0, null)
      const closing = host.close(relayId, undefined)

      // Feed 1,024 x 64 KiB (64 MiB) across the close window and after timeout.
      for (let i = 0; i < 512; i++) {
        stdout.write(chunk64k)
      }
      await vi.advanceTimersByTimeAsync(5_500)
      await closing
      expect(host.liveCount).toBe(1)
      expect(stdout.isPaused()).toBe(true)

      const seqAfterTimeout = host.list([relayId]).relays[0]?.nextSeq ?? 0
      for (let i = 0; i < 512; i++) {
        stdout.write(chunk64k)
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
      const seqAfterPostTimeoutFlood = host.list([relayId]).relays[0]?.nextSeq ?? 0

      // Post-timeout writes admit 0 lines because backpressure was restored, and total admitted
      // lines across the 64 MiB burst stay bounded near 1 MiB cap + 2 MiB close-drain headroom.
      expect(seqAfterPostTimeoutFlood).toBe(seqAfterTimeout)
      expect(seqAfterPostTimeoutFlood).toBeLessThanOrEqual(60)
      expect(stdout.isPaused()).toBe(true)

      // Recovery control: unblocking replay and acking drains remaining output and delivers relayExit.
      needDrain = false
      slowSocket.emit('drain')
      await attaching
      stdout.end()
      let guard = 0
      while (host.liveCount > 0 && guard < 100) {
        guard += 1
        const info = host.list([relayId]).relays[0]
        if (!info) {
          break
        }
        host.ack('app-1', relayId, info.nextSeq - 1)
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      expect(rawFrames).toContain('"relayExit"')
      expect(host.liveCount).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  // Audit/perf-scan regression: close-drain cap uses the spool's accounted size (including the
  // 64-byte per-record overhead), so blank-line bursts and repeated closes cannot bypass the cap.
  it('bounds spool memory across a blank-line burst and repeated closes', async () => {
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test injects deterministic spawn/reaper for blank-line close-drain cap check.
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
        'chat-blank-lines-bound'
      )
      if (!('relayId' in spawned)) {
        throw new Error('expected spawned relay')
      }
      const { relayId } = spawned

      const slowSocket = new PassThrough()
      let needDrain = true
      Object.defineProperty(slowSocket, 'writableNeedDrain', { get: () => needDrain })
      let rawFrames = ''
      slowSocket.on('data', (chunk: Buffer) => {
        rawFrames += chunk.toString('utf8')
      })
      stdout.write('seed-line\n')
      await new Promise<void>((resolve) => setImmediate(resolve))
      const attaching = host.attach('app-1', { socket: slowSocket }, relayId, 0)
      await vi.waitFor(() => expect(rawFrames).toContain('seed-line'))

      // Saturate the 1 MiB spool memory cap (~1.25 MiB held) so stdout pauses.
      const chunk64k = `${'b'.repeat(64 * 1024 - 1)}\n`
      for (let i = 0; i < 20; i++) {
        stdout.write(chunk64k)
      }
      await vi.waitFor(() => expect(stdout.isPaused()).toBe(true))

      child.exitCode = 0
      child.emit('exit', 0, null)

      // First close: write 512 KiB of blank lines (524,288 records = 32 MiB overhead if uncapped).
      const blankChunk1k = Buffer.alloc(1024, 0x0a)
      const firstClose = host.close(relayId, undefined)
      for (let i = 0; i < 512; i++) {
        stdout.write(blankChunk1k)
      }
      await vi.advanceTimersByTimeAsync(5_500)
      await firstClose
      expect(host.liveCount).toBe(1)
      expect(stdout.isPaused()).toBe(true)

      const seqAfterFirstClose = host.list([relayId]).relays[0]?.nextSeq ?? 0
      // Starting at ~1.25 MiB, cap + 2 MiB headroom (3 MiB) allows ~28,672 blank records + 1 chunk.
      expect(seqAfterFirstClose).toBeLessThanOrEqual(34_000)

      // Overlapping concurrent closes and a third sequential close with another 512 KiB blank burst
      // must stay paused and admit zero additional lines.
      const concurrentCloses = Promise.all([
        host.close(relayId, undefined),
        host.close(relayId, undefined)
      ])
      for (let i = 0; i < 256; i++) {
        stdout.write(blankChunk1k)
      }
      await vi.advanceTimersByTimeAsync(5_500)
      await concurrentCloses

      const thirdClose = host.close(relayId, undefined)
      for (let i = 0; i < 256; i++) {
        stdout.write(blankChunk1k)
      }
      await vi.advanceTimersByTimeAsync(5_500)
      await thirdClose

      expect(stdout.isPaused()).toBe(true)
      const seqAfterRepeatedCloses = host.list([relayId]).relays[0]?.nextSeq ?? 0
      expect(seqAfterRepeatedCloses).toBe(seqAfterFirstClose)

      // Recovery control: unblocking replay and acking delivers relayExit and removes the relay.
      needDrain = false
      slowSocket.emit('drain')
      await attaching
      stdout.end()
      let guard = 0
      while (host.liveCount > 0 && guard < 250) {
        guard += 1
        const info = host.list([relayId]).relays[0]
        if (!info) {
          break
        }
        host.ack('app-1', relayId, info.nextSeq - 1)
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      expect(rawFrames).toContain('"relayExit"')
      expect(host.liveCount).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
