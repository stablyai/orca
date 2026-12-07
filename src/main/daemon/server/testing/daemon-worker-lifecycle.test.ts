import '../../pty-subprocess/testing/mock-descendant-sweep'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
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
import * as sessionLifecycle from '../../sessions/session-worker-lifecycle'
import type { Session } from '../../sessions/session'
import { daemonHelloEndpointIdentity } from '../daemon-hello-endpoint-identity'
import type * as OwnedStagingModule from '../../../../shared/shell/launch/startup-command-owned-staging'
import { stageOwnedStartupCommand } from '../../../../shared/shell/launch/startup-command-owned-staging'
import { retireExhaustedWorkerLifecycleDaemon } from '../../providers/adapter/daemon-worker-lifecycle-binding'

const native = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock('../../../pty/worker-lifecycle/native-worker-lifecycle-broker', () => ({
  startWorkerLifecycleBroker: native.start
}))
vi.mock('../../../../shared/shell/launch/startup-command-owned-staging', async (importOriginal) => {
  const actual = await importOriginal<typeof OwnedStagingModule>()
  return { ...actual, stageOwnedStartupCommand: vi.fn(actual.stageOwnedStartupCommand) }
})
const actualStaging = await vi.importActual<typeof OwnedStagingModule>(
  '../../../../shared/shell/launch/startup-command-owned-staging'
)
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
  let inputClosedEvents: unknown[]
  let prepareSpawn: () => Promise<void>
  let returningSubprocess: () => void
  let spawned: number
  let finishBrokerStart: () => void
  let registerBroker: () => Promise<void>
  let writeFailure: boolean
  let inputClosed: boolean
  let closeInputOnWrite: boolean
  let notifyInputClosed: (() => void) | undefined

  beforeEach(async () => {
    vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '0')
    writes = []
    writeFailure = false
    inputClosed = false
    closeInputOnWrite = false
    notifyInputClosed = undefined
    vi.mocked(stageOwnedStartupCommand).mockImplementation(actualStaging.stageOwnedStartupCommand)
    events = []
    inputClosedEvents = []
    activation = Promise.resolve()
    enteredActivation = Promise.withResolvers<void>()
    native.start.mockReset()
    prepareSpawn = async () => {}
    returningSubprocess = () => {}
    spawned = 0
    finishBrokerStart = () => {}
    registerBroker = async () => {}
    native.start.mockImplementation(async (options: NativeOptions) => {
      brokerOptions = options
      finishBrokerStart()
      return {
        socketPath: join(dir, 'lifecycle.sock'),
        broker: { pid: 1234, version: 1 },
        stopped: Promise.resolve(true),
        register: async (input: {
          anchorMode: 'shell' | 'login'
          anchorPid: number
          shellPid: number
        }) => {
          await registerBroker()
          return { type: 'registered', id: 'c1', ...input, anchorVersion: 1, shellVersion: 1 }
        },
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
      write: (data) => {
        if (writeFailure) {
          throw new Error('fixture input failure')
        }
        writes.push(data)
        if (closeInputOnWrite) {
          inputClosed = true
          notifyInputClosed?.()
        }
      },
      isInputClosed: () => inputClosed,
      onInputClosed: (callback) => {
        notifyInputClosed = () => callback('fixture closed')
      },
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
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'daemon-lifecycle-')))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'test.token')
    server = new DaemonServer({
      socketPath,
      tokenPath,
      preparePtySpawn: () => prepareSpawn(),
      spawnSubprocess: () => {
        spawned++
        returningSubprocess()
        return subprocess
      },
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    client = new DaemonClient({ socketPath, tokenPath })
    client.onEvent((value) => {
      if (value && typeof value === 'object' && 'event' in value && value.event === 'inputClosed') {
        inputClosedEvents.push(value)
      }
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
    vi.unstubAllEnvs()
  })

  async function waitEvent(kind: WorkerLifecyclePtyEvent['kind']) {
    await expect.poll(() => events.some((event) => event.kind === kind)).toBe(true)
    const event = events.find((value) => value.kind === kind)
    if (!event) {
      throw new Error('Missing lifecycle event')
    }
    return event
  }

  function requestCreate() {
    return client.request<DaemonCreateOrAttachResult>('createOrAttach', {
      sessionId: 'worker',
      cols: 80,
      rows: 24,
      command: 'codex',
      launchAgent: 'codex',
      shellReadySupported: true,
      env: { ORCA_USE_RUST_PTY_HOST: '0' },
      workerLifecycle: {
        launchId: 'launch',
        helperPath: '/app/helper',
        socketRoot: '/app/private',
        codexNativePath: '/bin/codex',
        launcherPaths: []
      }
    })
  }

  async function create() {
    const created = await requestCreate()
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
    await brokerOptions.onAuthenticated({ pid: 2345, version: 1 })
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

  const stagedFiles = () => readdirSync(dir).filter((name) => name.startsWith('.start-'))
  const longCommand = `CODEX_HOME='/host/codex' ORCA_CODEX_HOME='/host/codex' codex -a on-request -s workspace-write -c 'approvals_reviewer="user"' ${'x'.repeat(1800)}`

  it('roundtrips explicit owner capability over the authenticated hello', () => {
    expect(client.getDaemonIdentity()).toMatchObject({
      workerLifecycle: true,
      workerLifecycleNodePty: true
    })
  })

  it('does not advertise lifecycle for a relay-only server or an owner that changed after construction', () => {
    const identity = {
      launchNonce: 'fixture',
      startedAtMs: 1,
      entryPath: null,
      appVersion: null,
      spawnerExecPath: null,
      providerRelay: true as const,
      providerRelayKeep: true as const,
      providerRelayAcks: true as const
    }
    const relay = daemonHelloEndpointIdentity(identity).daemonIdentity
    expect(relay).toMatchObject({
      providerRelay: true,
      providerRelayKeep: true,
      providerRelayAcks: true
    })
    expect(relay?.workerLifecycle).toBeUndefined()
    expect(relay?.workerLifecycleNodePty).toBeUndefined()
    vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '1')
    const changed = daemonHelloEndpointIdentity({
      ...identity,
      workerLifecycle: true
    }).daemonIdentity
    expect(changed?.workerLifecycle).toBeUndefined()
    expect(changed?.workerLifecycleNodePty).toBeUndefined()
    expect(daemonHelloEndpointIdentity({ ...identity, launchNonce: null })).toEqual({})
  })

  it.each(['broker-ready', 'registered'] as const)(
    'revokes when owner conditions change during %s',
    async (at) => {
      if (at === 'broker-ready') {
        finishBrokerStart = () => {
          vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '1')
        }
      } else {
        registerBroker = async () => {
          vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '1')
        }
      }
      const created = await requestCreate()
      emitData('\x1b]777;orca-shell-start:123\x07\x1b]777;orca-shell-ready\x07')
      await waitEvent('closed')
      expect(brokerOptions.signal.aborted).toBe(true)
      expect(events.filter((event) => event.kind === 'ready')).toEqual([])
      expect(writes).toEqual([])
      vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '0')
      await expect(
        client.request('workerLifecycleControl', {
          launchId: 'launch',
          sessionId: 'worker',
          incarnationId: created.incarnationId,
          action: 'start',
          command: longCommand
        })
      ).rejects.toThrow('worker_lifecycle_unavailable')
    }
  )

  it.each([undefined, '1', 'false', '00'])(
    'rejects stale hello and client env=0 when the daemon owner flag becomes %s',
    async (flag) => {
      vi.stubEnv('ORCA_USE_RUST_PTY_HOST', flag)
      await expect(requestCreate()).rejects.toThrow('worker_lifecycle_unavailable')
      expect(spawned).toBe(0)
      expect(native.start).not.toHaveBeenCalled()
      expect(writes).toEqual([])
    }
  )

  it.each(['preparation', 'returned-process'] as const)(
    'retires the selected launch after owner policy changes during %s',
    async (at) => {
      if (at === 'preparation') {
        prepareSpawn = async () => {
          vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '1')
        }
      } else {
        returningSubprocess = () => {
          vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '1')
        }
      }
      await expect(requestCreate()).rejects.toThrow('worker_lifecycle_unavailable')
      expect(spawned).toBe(at === 'preparation' ? 0 : 1)
      expect(native.start).not.toHaveBeenCalled()
      expect(writes).toEqual([])
      vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '0')
      prepareSpawn = async () => {}
      returningSubprocess = () => {}
      await expect(requestCreate()).rejects.toThrow('worker_lifecycle_unavailable')
      expect(spawned).toBe(at === 'preparation' ? 0 : 1)
    }
  )

  it('latches observed owner policy loss before control and never resurrects its grant', async () => {
    const identity = await create()
    vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '1')
    const start = () =>
      client.request('workerLifecycleControl', {
        ...identity,
        action: 'start',
        command: longCommand
      })
    await expect(start()).rejects.toThrow('worker_lifecycle_unavailable')
    expect(brokerOptions.signal.aborted).toBe(true)
    await waitEvent('closed')
    vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '0')
    await expect(start()).rejects.toThrow('worker_lifecycle_unavailable')
    expect(writes).toEqual([])
    expect(stagedFiles()).toEqual([])
  })

  it('stages the exact authenticated command once before delivering a bounded line', async () => {
    const identity = await create()
    await client.request('workerLifecycleControl', {
      ...identity,
      action: 'start',
      command: longCommand
    })
    const names = stagedFiles()
    expect(names).toHaveLength(1)
    expect(writes).toHaveLength(1)
    expect(Buffer.byteLength(writes[0])).toBeLessThanOrEqual(512)
    expect(writes[0]).not.toContain(longCommand)
    expect(readFileSync(join(dir, names[0]), 'utf8').split('\n').slice(1).join('\n')).toBe(
      `${longCommand}\n`
    )
    await brokerOptions.onAuthenticated({ pid: 2345, version: 1 })
    await waitEvent('authenticated')
    await expect.poll(stagedFiles).toEqual([])
    await client.request('workerLifecycleControl', { ...identity, action: 'activate' })
  })

  it.each(['stage-denied', 'write-failure', 'input-closed'] as const)(
    'revokes instead of typing or retaining a staged command after %s',
    async (condition) => {
      const identity = await create()
      if (condition === 'stage-denied') {
        chmodSync(dir, 0o777)
      }
      if (condition === 'write-failure') {
        writeFailure = true
      }
      if (condition === 'input-closed') {
        closeInputOnWrite = true
      }
      await expect(
        client.request('workerLifecycleControl', {
          ...identity,
          action: 'start',
          command: longCommand
        })
      ).rejects.toThrow()
      chmodSync(dir, 0o700)
      await waitEvent('closed')
      expect(brokerOptions.signal.aborted).toBe(true)
      await expect.poll(stagedFiles).toEqual([])
      expect(writes).toHaveLength(condition === 'input-closed' ? 1 : 0)
      if (condition === 'input-closed') {
        await expect
          .poll(() => inputClosedEvents)
          .toEqual([
            {
              type: 'event',
              event: 'inputClosed',
              sessionId: 'worker',
              payload: { incarnationId: identity.incarnationId }
            }
          ])
      }
      await expect(
        client.request('workerLifecycleControl', { ...identity, action: 'activate' })
      ).rejects.toThrow('worker_lifecycle_unavailable')
    }
  )

  it('cleans staging if the physical session ends before the start submission', async () => {
    const identity = await create()
    vi.mocked(stageOwnedStartupCommand).mockImplementationOnce(async (input) => {
      const staged = await actualStaging.stageOwnedStartupCommand(input)
      exit()
      return staged
    })
    await expect(
      client.request('workerLifecycleControl', {
        ...identity,
        action: 'start',
        command: longCommand
      })
    ).rejects.toThrow('worker_lifecycle_unavailable')
    await waitEvent('closed')
    expect(writes).toEqual([])
    await expect.poll(stagedFiles).toEqual([])
    expect(brokerOptions.signal.aborted).toBe(true)
  })

  it.each([
    'revoke',
    'broker-close',
    'physical-exit',
    'disconnect',
    'dispose',
    'duplicate-start'
  ] as const)('cleans only owned staging and retires authority on %s', async (condition) => {
    const identity = await create()
    await client.request('workerLifecycleControl', {
      ...identity,
      action: 'start',
      command: longCommand
    })
    expect(stagedFiles()).toHaveLength(1)
    if (condition === 'revoke') {
      await client.request('workerLifecycleControl', { ...identity, action: 'revoke' })
    }
    if (condition === 'broker-close') {
      brokerOptions.onClosed()
    }
    if (condition === 'physical-exit') {
      exit()
    }
    if (condition === 'disconnect') {
      client.disconnect()
    }
    if (condition === 'dispose') {
      await server.shutdown()
    }
    if (condition === 'duplicate-start') {
      await expect(
        client.request('workerLifecycleControl', {
          ...identity,
          action: 'start',
          command: longCommand
        })
      ).rejects.toThrow('worker_lifecycle_unavailable')
    }
    await expect.poll(() => brokerOptions.signal.aborted).toBe(true)
    await expect.poll(stagedFiles).toEqual([])
    expect(writes).toHaveLength(1)
  })

  it('does not stage under an old generation or start after cancellation', async () => {
    const identity = await create()
    await expect(
      client.request('workerLifecycleControl', {
        ...identity,
        incarnationId: 'old-generation',
        action: 'start',
        command: longCommand
      })
    ).rejects.toThrow('worker_lifecycle_unavailable')
    await expect.poll(stagedFiles).toEqual([])
    expect(writes).toEqual([])
    await client.request('workerLifecycleControl', { ...identity, action: 'revoke' })
    await expect(
      client.request('workerLifecycleControl', {
        ...identity,
        action: 'start',
        command: longCommand
      })
    ).rejects.toThrow('worker_lifecycle_unavailable')
    await expect.poll(stagedFiles).toEqual([])
    expect(writes).toEqual([])
  })

  it.each([
    'revoke',
    'disconnect',
    'physical-exit',
    'duplicate-start',
    'broker-close',
    'shutdown'
  ] as const)('revokes during pending staging before cleanup completes: %s', async (condition) => {
    const identity = await create()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.mocked(stageOwnedStartupCommand).mockImplementationOnce(async (input) => {
      const staged = await actualStaging.stageOwnedStartupCommand(input)
      entered.resolve()
      await release.promise
      return staged
    })
    const starting = client
      .request('workerLifecycleControl', {
        ...identity,
        action: 'start',
        command: longCommand
      })
      .catch((error: unknown) => error)
    await entered.promise
    let terminal: Promise<unknown> | undefined
    let shutdownDone = false
    try {
      expect(await client.request('ping', undefined)).toEqual({ pong: true })
      if (condition === 'revoke') {
        await client.request('workerLifecycleControl', { ...identity, action: 'revoke' })
      } else if (condition === 'disconnect') {
        client.disconnect()
      } else if (condition === 'physical-exit') {
        exit()
      } else if (condition === 'duplicate-start') {
        terminal = client
          .request('workerLifecycleControl', {
            ...identity,
            action: 'start',
            command: longCommand
          })
          .catch((error: unknown) => error)
      } else if (condition === 'broker-close') {
        brokerOptions.onClosed()
      } else {
        terminal = server.shutdown().then(() => {
          shutdownDone = true
        })
      }
      await expect.poll(() => brokerOptions.signal.aborted).toBe(true)
      expect(writes).toEqual([])
      expect(stagedFiles()).toHaveLength(1)
      expect(shutdownDone).toBe(false)
    } finally {
      release.resolve()
    }
    expect(await starting).toBeInstanceOf(Error)
    await terminal
    await expect.poll(stagedFiles).toEqual([])
    expect(writes).toEqual([])
    expect(events.filter((event) => event.kind === 'authenticated')).toEqual([])
    if (condition === 'shutdown') {
      expect(shutdownDone).toBe(true)
    }
  })

  it('rejects activation and cancels authentication while asynchronous cleanup is pending', async () => {
    const identity = await create()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.mocked(stageOwnedStartupCommand).mockImplementationOnce(async (input) => {
      const staged = await actualStaging.stageOwnedStartupCommand(input)
      const cleanup = staged.cleanup.bind(staged)
      staged.cleanup = async () => {
        entered.resolve()
        await release.promise
        return cleanup()
      }
      return staged
    })
    await client.request('workerLifecycleControl', {
      ...identity,
      action: 'start',
      command: longCommand
    })
    const authenticated = brokerOptions.onAuthenticated({ pid: 2345, version: 1 })
    const rejected = expect(authenticated).rejects.toThrow('worker_lifecycle_unavailable')
    await entered.promise
    const activationAttempt = client.request('workerLifecycleControl', {
      ...identity,
      action: 'activate'
    })
    const activationRejected = expect(activationAttempt).rejects.toThrow(
      'worker_lifecycle_unavailable'
    )
    try {
      expect(await client.request('ping', undefined)).toEqual({ pong: true })
      await expect.poll(() => brokerOptions.signal.aborted).toBe(true)
      expect(events.filter((event) => event.kind === 'authenticated')).toEqual([])
    } finally {
      release.resolve()
    }
    await Promise.all([rejected, activationRejected])
    await expect.poll(stagedFiles).toEqual([])
    expect(events.filter((event) => event.kind === 'authenticated')).toEqual([])
  })

  it.each(['incarnation', 'pty', 'owner-policy'] as const)(
    'rejects a changed %s after staging awaits',
    async (changed) => {
      let captured: Session | undefined
      const bind = sessionLifecycle.bind
      const observer = vi
        .spyOn(sessionLifecycle, 'bind')
        .mockImplementationOnce((session, close) => {
          captured = session
          return bind(session, close)
        })
      const identity = await create()
      observer.mockRestore()
      if (!captured) {
        throw new Error('Missing physical session')
      }
      const session = captured
      vi.mocked(stageOwnedStartupCommand).mockImplementationOnce(async (input) => {
        const staged = await actualStaging.stageOwnedStartupCommand(input)
        if (changed === 'incarnation') {
          Object.defineProperty(session, 'incarnationId', { value: 'new-incarnation' })
        } else if (changed === 'pty') {
          vi.spyOn(session, 'getMasterFd').mockReturnValue(8)
        } else {
          vi.stubEnv('ORCA_USE_RUST_PTY_HOST', '1')
        }
        return staged
      })
      await expect(
        client.request('workerLifecycleControl', {
          ...identity,
          action: 'start',
          command: longCommand
        })
      ).rejects.toThrow('worker_lifecycle_unavailable')
      expect(writes).toEqual([])
      expect(stagedFiles()).toEqual([])
      expect(brokerOptions.signal.aborted).toBe(true)
    }
  )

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
