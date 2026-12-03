import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonServer } from '../daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { parseWorkerLifecycleEvent } from '../../protocol/daemon-worker-lifecycle-protocol'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import type { DaemonCreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { WorkerLifecyclePtyEvent } from '../../../pty/worker-lifecycle/worker-lifecycle-pty-contract'
import type { startWorkerLifecycleBroker } from '../../../pty/worker-lifecycle/native-worker-lifecycle-broker'
import { DaemonWorkerLifecycle } from '../daemon-worker-lifecycle'
import { DaemonClientConnections } from '../daemon-client-connections'
import { DaemonStreamDataBatcher } from '../../transport/stream/daemon-stream-data-batcher'
import { createNoopDaemonFileLog } from '../../observability/daemon-file-log'
import { retireExhaustedWorkerLifecycleDaemon } from '../../providers/adapter/daemon-worker-lifecycle-binding'

const native = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock('../../../pty/worker-lifecycle/native-worker-lifecycle-broker', () => ({
  startWorkerLifecycleBroker: native.start
}))
type NativeOptions = Parameters<typeof startWorkerLifecycleBroker>[0]

// Real authenticated sockets, admission, Session and stream framing; only the OS broker is substituted.
// This verifies daemon state/retirement, not native code authentication or Seatbelt behavior.
describe.skipIf(process.platform !== 'darwin')('daemon worker lifecycle custody', () => {
  let dir: string
  let client: DaemonClient
  let server: DaemonServer
  let brokerOptions: NativeOptions
  let activation: Promise<void>
  let enteredActivation: ReturnType<typeof Promise.withResolvers<void>>
  let emitData: (data: string) => void
  let exit: () => void
  let writes: string[]
  let events: WorkerLifecyclePtyEvent[]
  let prepareSpawn: () => Promise<void>

  beforeEach(async () => {
    writes = []
    events = []
    activation = Promise.resolve()
    enteredActivation = Promise.withResolvers<void>()
    native.start.mockReset()
    prepareSpawn = async () => {}
    native.start.mockImplementation(async (options: NativeOptions) => {
      brokerOptions = options
      return {
        socketPath: '/private/fixture/lifecycle.sock',
        broker: { pid: 1234, version: 1 },
        register: async (input: {
          anchorMode: 'shell' | 'login'
          anchorPid: number
          shellPid: number
        }) => ({ type: 'registered', id: 'c1', ...input, anchorVersion: 1, shellVersion: 1 }),
        activate: async () => {
          enteredActivation.resolve()
          await activation
        },
        close() {}
      }
    })
    let notifyExit: ((code: number) => void) | undefined
    let masterFd: number | null = 7
    exit = () => {
      masterFd = null
      notifyExit?.(0)
    }
    const subprocess: SubprocessHandle = {
      pid: 999_999_999,
      shellPath: '/bin/zsh',
      getMasterFd: () => masterFd,
      getForegroundProcess: () => null,
      write: (data) => writes.push(data),
      resize() {},
      kill: () => exit(),
      forceKill: () => exit(),
      terminateOwnedTree: () => 'unavailable',
      signal() {},
      onData: (callback) => {
        emitData = callback
      },
      onExit: (callback) => {
        notifyExit = callback
      },
      dispose() {}
    }
    dir = mkdtempSync(join(tmpdir(), 'daemon-lifecycle-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'test.token')
    server = new DaemonServer({
      socketPath,
      tokenPath,
      preparePtySpawn: () => prepareSpawn(),
      spawnSubprocess: () => subprocess,
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    client = new DaemonClient({ socketPath, tokenPath })
    client.onEvent((value) => {
      if (
        value &&
        typeof value === 'object' &&
        'event' in value &&
        value.event === 'workerLifecycle' &&
        'payload' in value
      ) {
        events.push(parseWorkerLifecycleEvent(value.payload))
      }
    })
    await client.ensureConnected()
  })

  afterEach(async () => {
    client?.disconnect()
    await server?.shutdown()
    rmSync(dir, { recursive: true, force: true })
  })

  async function waitEvent(kind: WorkerLifecyclePtyEvent['kind']) {
    await expect.poll(() => events.some((event) => event.kind === kind)).toBe(true)
    const event = events.find((value) => value.kind === kind)
    if (!event) {
      throw new Error('Missing lifecycle event')
    }
    return event
  }

  async function create() {
    const created = await client.request<DaemonCreateOrAttachResult>('createOrAttach', {
      sessionId: 'worker',
      cols: 80,
      rows: 24,
      command: 'codex',
      launchAgent: 'codex',
      shellReadySupported: true,
      workerLifecycle: {
        launchId: 'launch',
        helperPath: '/app/helper',
        socketRoot: '/app/private',
        codexNativePath: '/bin/codex',
        launcherPaths: []
      }
    })
    expect(writes).toEqual([])
    emitData('\x1b]777;orca-shell-start:123\x07\x1b]777;orca-shell-ready\x07')
    await waitEvent('ready')
    if (!created.incarnationId) {
      throw new Error('Missing physical incarnation')
    }
    return { launchId: 'launch', sessionId: 'worker', incarnationId: created.incarnationId }
  }

  async function authenticate() {
    const identity = await create()
    await client.request('workerLifecycleControl', {
      ...identity,
      action: 'start',
      command: 'codex --fixed'
    })
    expect(writes.join('')).toContain('codex --fixed')
    brokerOptions.onAuthenticated({ pid: 2345, version: 1 })
    await waitEvent('authenticated')
    return identity
  }

  const report = {
    type: 'request',
    id: 'r1',
    operation: 'worker_done',
    requestId: 'done',
    outcome: 'succeeded',
    body: 'finished'
  } as const

  it('keeps replay tombstones bounded and identifies exhausted launch capacity', () => {
    const control = new Socket()
    const stream = new Socket()
    const pair = {
      clientId: 'budget-owner',
      controlSocket: control,
      streamSocket: stream,
      authenticatedPairEstablished: true
    }
    const streams = new DaemonStreamDataBatcher(() => pair)
    const connections = new DaemonClientConnections({
      token: 'isolated-budget-fixture',
      protocolVersion: 0,
      identity: {
        launchNonce: null,
        startedAtMs: null,
        entryPath: null,
        appVersion: null,
        spawnerExecPath: null
      },
      log: createNoopDaemonFileLog(),
      streamDataBatcher: streams,
      isAcceptingWork: () => true,
      onTransportChanged() {},
      onConnectionAccepted() {},
      onAuthenticatedPair() {},
      onLastAuthenticatedClientDisconnected() {},
      onControlRequest() {},
      onControlReplaced() {},
      onClientDisconnected() {},
      onStreamDisconnected() {}
    })
    vi.spyOn(connections, 'get').mockReturnValue(pair)
    const lifecycle = new DaemonWorkerLifecycle(connections, streams)
    const plan = {
      helperPath: '/app/helper',
      socketRoot: '/app/private',
      codexNativePath: '/bin/codex',
      launcherPaths: []
    }
    for (let i = 0; i < 1024; i++) {
      lifecycle
        .prepare(pair.clientId, control, `worker-${i}`, { ...plan, launchId: `attempt-${i}` })
        .close()
    }
    expect(() =>
      lifecycle.prepare(pair.clientId, control, 'fresh', { ...plan, launchId: 'attempt-0' })
    ).toThrow('worker_lifecycle_unavailable')
    expect(() =>
      lifecycle.prepare(pair.clientId, control, 'fresh', { ...plan, launchId: 'attempt-1024' })
    ).toThrow('worker_lifecycle_launch_capacity_exhausted')
    lifecycle.dispose()
    control.destroy()
    stream.destroy()
  })

  it.each(['idle', 'other-client', 'live-session', 'different-identity'] as const)(
    'capacity retirement uses existing safe idle admission: %s',
    async (condition) => {
      const other =
        condition === 'other-client'
          ? new DaemonClient({
              socketPath: getDaemonSocketPath(dir),
              tokenPath: join(dir, 'test.token')
            })
          : undefined
      try {
        await other?.ensureConnected()
        if (condition === 'live-session') {
          await create()
        }
        const observed = client.getDaemonIdentity()
        const identity =
          condition === 'different-identity' && observed
            ? { ...observed, launchNonce: 'replacement' }
            : observed
        expect(
          await retireExhaustedWorkerLifecycleDaemon(
            client,
            identity,
            new Error('worker_lifecycle_launch_capacity_exhausted')
          )
        ).toBe(condition === 'idle')
        if (condition !== 'idle') {
          expect(await client.request('ping', undefined)).toEqual({ pong: true })
        }
      } finally {
        other?.disconnect()
      }
    }
  )

  it('does not retire while an admitted spawn has not published its session', async () => {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    prepareSpawn = async () => {
      entered.resolve()
      await resume.promise
    }
    const pending = client.request('createOrAttach', {
      sessionId: 'pending-spawn',
      cols: 80,
      rows: 24
    })
    await entered.promise
    try {
      expect(
        await retireExhaustedWorkerLifecycleDaemon(
          client,
          client.getDaemonIdentity(),
          new Error('worker_lifecycle_launch_capacity_exhausted')
        )
      ).toBe(false)
    } finally {
      resume.resolve()
      await pending
    }
    expect(await client.request('ping', undefined)).toEqual({ pong: true })
  })

  it.each([true, false])(
    'retires grants before connection observers on explicit=%s close',
    async (explicit) => {
      expect(Boolean(client.deriveStartKey('lifecycle-reset-test'))).toBe(true)
      const order: string[] = []
      const retiredKeyAccess: boolean[] = []
      const closed = Promise.withResolvers<boolean>()
      client.onConnectionRetired(() => {
        order.push('retired')
        retiredKeyAccess.push(client.deriveStartKey('lifecycle-reset-test') !== null)
      })
      client.onConnectionClosed((value) => {
        order.push('closed')
        closed.resolve(value)
      })
      if (explicit) {
        client.disconnect()
      } else {
        await server.shutdown()
      }
      expect(await closed.promise).toBe(explicit)
      expect(order).toEqual(['retired', 'closed'])
      expect(retiredKeyAccess).toEqual([false])
      expect(client.deriveStartKey('lifecycle-reset-test')).toBeNull()
      client.disconnect()
      expect(order.filter((value) => value === 'retired')).toEqual(['retired'])
    }
  )

  it('rejects activation before authentication and never releases the startup command', async () => {
    const identity = await create()
    await expect(
      client.request('workerLifecycleControl', { ...identity, action: 'activate' })
    ).rejects.toThrow('worker_lifecycle_unavailable')
    await waitEvent('closed')
    expect(brokerOptions.signal.aborted).toBe(true)
    await expect(
      client.request('workerLifecycleControl', { ...identity, action: 'start', command: 'codex' })
    ).rejects.toThrow('worker_lifecycle_unavailable')
    expect(writes).toEqual([])
  })

  it('answers the first report while activation waits for its control reply', async () => {
    const identity = await authenticate()
    const barrier = Promise.withResolvers<void>()
    activation = barrier.promise
    const activating = client.request('workerLifecycleControl', { ...identity, action: 'activate' })
    try {
      await enteredActivation.promise
      const pending = brokerOptions.onRequest(report, brokerOptions.signal)
      await waitEvent('request')
      await client.request('workerLifecycleControl', {
        ...identity,
        action: 'response',
        id: 'r1',
        result: { ok: false, state: 'rejected' }
      })
      await expect(pending).resolves.toEqual({ ok: false, state: 'rejected' })
    } finally {
      barrier.resolve()
      await activating
    }
  })

  it('notifies the original pair after physical exit and rejects its pending report', async () => {
    const identity = await authenticate()
    await client.request('workerLifecycleControl', { ...identity, action: 'activate' })
    const pending = brokerOptions.onRequest(report, brokerOptions.signal)
    const rejected = expect(pending).rejects.toThrow('worker_lifecycle_unavailable')
    await waitEvent('request')
    exit()
    await rejected
    await expect(waitEvent('closed')).resolves.toMatchObject(identity)
    expect(brokerOptions.signal.aborted).toBe(true)
    await expect(
      client.request('workerLifecycleControl', {
        ...identity,
        action: 'response',
        id: 'r1',
        result: { ok: true }
      })
    ).rejects.toThrow('worker_lifecycle_unavailable')
  })

  it('does not transplant custody onto a reconnect with the same client and session IDs', async () => {
    const identity = await authenticate()
    await client.request('workerLifecycleControl', { ...identity, action: 'activate' })
    const pending = brokerOptions.onRequest(report, brokerOptions.signal)
    const rejected = expect(pending).rejects.toThrow('worker_lifecycle_unavailable')
    await waitEvent('request')
    client.disconnect()
    await rejected
    expect(brokerOptions.signal.aborted).toBe(true)
    await client.ensureConnected()
    await expect(
      client.request('workerLifecycleControl', { ...identity, action: 'activate' })
    ).rejects.toThrow('worker_lifecycle_unavailable')
  })
})
