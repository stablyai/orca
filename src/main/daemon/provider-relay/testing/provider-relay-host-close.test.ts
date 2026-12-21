import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../../../provider-process/provider-process-close'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { stopListedDedicatedProviderRelay } from '../../../provider-relay/provider-relay-chat-drop'
import {
  forgetListedProviderRelayChat,
  keptProviderRelayOutstanding,
  registerReattachableProviderRelayAgent
} from '../../../provider-relay/provider-relay-launch-inventory'
import { installProviderRelayRoute } from '../../../provider-relay/provider-relay-route'
import {
  installProviderRelayRunGate,
  providerRelayRunLiveness
} from '../../../provider-relay/provider-relay-run-liveness'
import { ProviderRelayCloseState } from '../provider-relay-close-state'
import { ProviderRelayHost } from '../provider-relay-host'
import type { ProviderRelayDirectory } from '../provider-relay-directory'

const tempDirs: string[] = []

afterEach(async () => {
  installProviderRelayRunGate(null)
  installProviderRelayRoute(null)
  forgetListedProviderRelayChat('chat-inflight-reap')
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function fakeManagedProcess(
  nextCloseResult: () => ProviderProcessCloseResult
): ManagedProviderProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: 42_420,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  const exitListeners: ((exit: { code: number | null; signal: NodeJS.Signals | null }) => void)[] =
    []
  let exited = false
  let lastCloseResult: ProviderProcessCloseResult | null = null
  let exitStatus: { code: number | null; signal: NodeJS.Signals | null } | null = null
  let resolveExit = (): void => {}
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve
  })
  const managed = {
    child,
    supervised: false,
    processless: false,
    get rootVerdict() {
      return exited ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return exited
    },
    get lastCloseResult() {
      return lastCloseResult
    },
    get exitStatus() {
      return exitStatus
    },
    exitPromise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: (listener: (exit: { code: number | null; signal: NodeJS.Signals | null }) => void) => {
      exitListeners.push(listener)
    },
    terminateTree: async () => ({ root: 'exited', tree: 'exited' }),
    close: async () => {
      const result = nextCloseResult()
      lastCloseResult = result
      if (result.root === 'exited' && !exited) {
        exited = true
        exitStatus = { code: 0, signal: null }
        for (const listener of exitListeners) {
          listener(exitStatus)
        }
        resolveExit()
      }
      return result
    },
    closeWriter: async () => nextCloseResult()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay uses only these ManagedProviderProcess members.
  return managed as unknown as ManagedProviderProcess
}

describe('ProviderRelayHost.close', () => {
  it('keeps the relay registered and returns false until both root and descendant tree are proven exited', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-close-'))
    tempDirs.push(dir)

    const closeResults: ProviderProcessCloseResult[] = [
      { root: 'exited', tree: 'live' },
      { root: 'exited', tree: 'unverifiable' },
      { root: 'exited', tree: 'exited' }
    ]
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () =>
          fakeManagedProcess(() => closeResults.shift() ?? { root: 'exited', tree: 'exited' }),
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'exited',
          treeVerdict: 'exited',
          forcedReapAttempted: false
        })
      })
    })

    const spawned = await host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'chat-tree-proof',
      undefined,
      'codex-app-server'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }
    const { relayId } = spawned

    // Attempt 1: root exited, descendant tree still live -> must fail closed and keep relay registered.
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    const afterLive = host.list([relayId]).relays
    expect(afterLive).toHaveLength(1)
    expect(afterLive[0].exit).not.toBeNull()
    expect(afterLive[0].treeCloseUnproven).toBe(true)
    expect(keptProviderRelayOutstanding(afterLive[0])).toBe(false)

    // Attempt 2: root exited, descendant tree unverifiable -> must still fail closed and keep relay registered.
    await expect(host.close(relayId, undefined)).resolves.toBe(false)
    expect(host.list([relayId]).relays).toHaveLength(1)

    // Attempt 3: root exited and descendant tree proven exited -> removes relay and returns true.
    await expect(host.close(relayId, undefined)).resolves.toBe(true)
    expect(host.list([relayId]).relays).toHaveLength(0)

    await host.dispose()
  })

  it('removes a relay whose root had already exited before any close was attempted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-close-dead-'))
    tempDirs.push(dir)

    let triggerExit = (): void => {}
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          const proc = fakeManagedProcess(() => ({ root: 'exited', tree: 'unverifiable' }))
          const origOnExit = proc.onExit.bind(proc)
          const listeners: Parameters<ManagedProviderProcess['onExit']>[0][] = []
          proc.onExit = (listener) => {
            listeners.push(listener)
            origOnExit(listener)
          }
          triggerExit = () => {
            for (const listener of listeners) {
              listener({ code: 137, signal: null, processless: false })
            }
          }
          return proc
        },
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'unverifiable',
          treeVerdict: 'unverifiable',
          forcedReapAttempted: false
        })
      })
    })

    const spawned = await host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'chat-already-dead',
      undefined,
      'codex-app-server'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }
    triggerExit()
    await expect(host.close(spawned.relayId, undefined)).resolves.toBe(true)
    expect(host.list([spawned.relayId]).relays).toHaveLength(0)
    await host.dispose()
  })

  it('keeps the relay registered and returns false for both overlapping closes when reap settles unproven', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-overlap-'))
    tempDirs.push(dir)

    let emitExit = (): void => {}
    let settleReap = (_result: ProviderProcessCloseResult): void => {}
    let sharedClose: Promise<ProviderProcessCloseResult> | null = null

    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          const proc = fakeManagedProcess(() => ({ root: 'exited', tree: 'unverifiable' }))
          const listeners: Parameters<ManagedProviderProcess['onExit']>[0][] = []
          const origOnExit = proc.onExit.bind(proc)
          proc.onExit = (listener) => {
            listeners.push(listener)
            origOnExit(listener)
          }
          emitExit = () => {
            for (const listener of listeners) {
              listener({ code: 0, signal: null, processless: false })
            }
          }
          proc.close = () => {
            sharedClose ??= new Promise<ProviderProcessCloseResult>((resolve) => {
              settleReap = resolve
            })
            return sharedClose
          }
          return proc
        },
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'unverifiable',
          treeVerdict: 'unverifiable',
          forcedReapAttempted: false
        })
      })
    })

    const spawned = await host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'chat-overlap-close',
      undefined,
      'codex-app-server'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }
    const { relayId } = spawned

    // Close A starts while the relay is live; root exits before reap settles; Close B joins the same close.
    const closeA = host.close(relayId, undefined)
    emitExit()
    const closeB = host.close(relayId, undefined)
    settleReap({ root: 'exited', tree: 'unverifiable' })

    const [resA, resB] = await Promise.all([closeA, closeB])
    expect(resA).toBe(false)
    expect(resB).toBe(false)
    const listed = host.list([relayId]).relays
    expect(listed).toHaveLength(1)
    expect(listed[0].treeCloseUnproven).toBe(true)
    await host.dispose()
  })

  it('reports treeCloseUnproven and refuses unopened deletion while reap is in flight after root exit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-inflight-'))
    tempDirs.push(dir)

    const chatKey = 'chat-inflight-reap'
    let emitExit = (): void => {}
    let settleFirstReap = (_result: ProviderProcessCloseResult): void => {}
    let sharedClose: Promise<ProviderProcessCloseResult> | null = null
    let closeAttempt = 0

    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          const proc = fakeManagedProcess(() => ({ root: 'exited', tree: 'exited' }))
          const listeners: Parameters<ManagedProviderProcess['onExit']>[0][] = []
          const origOnExit = proc.onExit.bind(proc)
          proc.onExit = (listener) => {
            listeners.push(listener)
            origOnExit(listener)
          }
          emitExit = () => {
            for (const listener of listeners) {
              listener({ code: 0, signal: null, processless: false })
            }
          }
          proc.close = () => {
            if (closeAttempt === 0) {
              sharedClose ??= new Promise<ProviderProcessCloseResult>((resolve) => {
                settleFirstReap = (result) => {
                  closeAttempt = 1
                  sharedClose = null
                  resolve(result)
                }
              })
              return sharedClose
            }
            return Promise.resolve({ root: 'exited', tree: 'exited' })
          }
          return proc
        },
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'exited',
          treeVerdict: 'exited',
          forcedReapAttempted: false
        })
      })
    })

    const spawned = await host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      chatKey,
      undefined,
      'codex-app-server'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }
    const { relayId } = spawned

    let resolveDeleteCloseRequested = (): void => {}
    const deleteCloseRequested = new Promise<void>((resolve) => {
      resolveDeleteCloseRequested = resolve
    })
    const rawDaemonClient = {
      connectedListeners: new Set<() => void>(),
      isConnected: () => true,
      ensureConnectedWithin: async () => {},
      getAuthenticatedConnectionGeneration: () => 1,
      getDaemonIdentity: () => ({ providerRelay: true, pid: 1, startedAtMs: 1, launchNonce: 'd1' }),
      onEvent: () => () => {},
      onConnectionClosed: () => () => {},
      onDisconnected: () => () => {},
      request: async (type: string, payload?: { relayId?: string; relayIds?: string[] }) => {
        if (type === 'relayClose' && payload?.relayId) {
          resolveDeleteCloseRequested()
          return { closed: await host.close(payload.relayId, undefined) }
        }
        if (type === 'relayList') {
          return {
            ...host.list(payload?.relayIds),
            daemonInstance: 'd1',
            closesFinishedRelays: true
          }
        }
        return {}
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelayChannel uses only these DaemonClient members.
    const daemonClient = rawDaemonClient as unknown as DaemonClient
    registerReattachableProviderRelayAgent('codex-app-server', { provider: 'codex' })
    installProviderRelayRoute({
      appVersion: '1.4.288',
      idleStopMs: () => null,
      current: async () => daemonClient,
      all: async () => [daemonClient]
    })

    const inFlightClose = host.close(relayId, undefined)
    emitExit()

    // Between root exit and reap completion: info() must advertise treeCloseUnproven (exited relays are no longer outstanding for sends).
    const duringReap = host.list([relayId]).relays
    expect(duringReap).toHaveLength(1)
    expect(duringReap[0].exit).not.toBeNull()
    expect(duringReap[0].treeCloseUnproven).toBe(true)
    expect(keptProviderRelayOutstanding(duringReap[0])).toBe(false)

    // Unopened deletion joins the in-flight reap through the real run-liveness gate and refuses to proceed when reap settles unproven.
    const record = {
      sessionId: chatKey,
      provider: 'codex',
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed',
        relayId,
        daemon: { instance: 'd1', pid: 1, startedAtMs: 1 },
        agent: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          pid: 42_420,
          processStartTimeMs: 1,
          spawnToken: 'tok-inflight'
        }
      }
    }
    installProviderRelayRunGate((key, options) =>
      key === chatKey
        ? providerRelayRunLiveness(record, {
            fresh: true,
            ...(options?.requireTreeCloseProof ? { requireTreeCloseProof: true } : {})
          })
        : Promise.resolve('gone')
    )
    const deleteWhileInFlight = stopListedDedicatedProviderRelay(chatKey)
    await deleteCloseRequested
    settleFirstReap({ root: 'exited', tree: 'unverifiable' })

    expect(await inFlightClose).toBe(false)
    expect(await deleteWhileInFlight).toBe(false)
    expect(host.list([relayId]).relays).toHaveLength(1)

    // Retry once reap proves tree exit -> unopened deletion succeeds and removes the relay.
    expect(await stopListedDedicatedProviderRelay(chatKey)).toBe(true)
    expect(host.list([relayId]).relays).toHaveLength(0)
    await host.dispose()
  })

  it('accepts a voluntary Windows self-exit in finished-only close proof without poisoning treeCloseUnproven', () => {
    const state = new ProviderRelayCloseState()
    expect(state.proveTreeExited({ root: 'exited', tree: 'unverifiable', selfExit: true })).toBe(
      true
    )
    expect(state.treeCloseUnproven).toBe(false)
    expect(state.proveTreeExited({ root: 'exited', tree: 'unverifiable' })).toBe(false)
    expect(state.treeCloseUnproven).toBe(true)
  })

  it.each([
    { held: 'its owner never proved the group gone', groupVerdict: 'unverifiable', lost: true },
    { held: 'a snapshot is still held for the next reap', groupVerdict: 'exited', lost: false }
  ] as const)(
    'keeps an unverifiable tree close unproven while $held',
    async ({ groupVerdict, lost }) => {
      const managed = fakeManagedProcess(() => ({ root: 'exited', tree: 'unverifiable' }))
      Object.assign(managed.child, { groupVerdict })
      const state = new ProviderRelayCloseState()
      const result = await state.close(true, managed, {
        capture: async () => {},
        reap: async () => 'unverifiable',
        treeVerdict: 'unverifiable',
        treeUnobservable: lost
      })
      expect(state.treeCloseUnproven).toBe(true)
      expect(state.canRemove(true, result)).toBe(false)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'settles an unobservable supervised POSIX close on retry only once its process group is empty',
    async () => {
      const groupMember = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
        detached: true,
        stdio: 'ignore'
      })
      const memberExit = once(groupMember, 'exit')
      let memberExited = false
      try {
        await once(groupMember, 'spawn')
        const pgid = groupMember.pid!
        const makeManaged = () => {
          const managed = fakeManagedProcess(() => ({ root: 'exited', tree: 'unverifiable' }))
          Object.assign(managed, { supervised: true })
          Object.assign(managed.child, { groupVerdict: 'unverifiable', writerPid: pgid })
          return managed
        }
        const tree = (unobservable: boolean) => ({
          capture: async () => {},
          reap: async () => 'unverifiable' as const,
          treeVerdict: 'unverifiable' as const,
          treeUnobservable: unobservable
        })

        // Group still has a live member: stays unproven.
        const unobservable = new ProviderRelayCloseState()
        const managed = makeManaged()
        const whileAlive = await unobservable.close(true, managed, tree(true))
        expect(unobservable.treeCloseUnproven).toBe(true)
        expect(unobservable.canRemove(true, whileAlive)).toBe(false)

        groupMember.kill('SIGKILL')
        await memberExit
        memberExited = true

        // Observed tree (treeUnobservable: false) still must not settle from group absence alone.
        const observed = new ProviderRelayCloseState()
        const observedResult = await observed.close(true, makeManaged(), tree(false))
        expect(observed.treeCloseUnproven).toBe(true)
        expect(observed.canRemove(true, observedResult)).toBe(false)

        // Unobservable tree settles on retry once the owned process group is empty.
        const afterExit = await unobservable.close(false, managed, tree(true))
        expect(unobservable.treeCloseUnproven).toBe(false)
        expect(unobservable.canRemove(false, afterExit)).toBe(true)
      } finally {
        if (!memberExited && groupMember.pid) {
          try {
            process.kill(-groupMember.pid, 'SIGKILL')
          } catch {}
          await memberExit.catch(() => {})
        }
      }
    }
  )

  it.each(['closed admission', 'missed readiness'])(
    'keeps an unproven tree indexed after %s',
    async (reason) => {
      const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-retire-race-'))
      tempDirs.push(dir)

      let accepting = true
      let resolveReady = (): void => {}
      const ready = new Promise<void>((resolve) => {
        resolveReady = resolve
      })
      let markSpawnStarted = (): void => {}
      const spawnStarted = new Promise<void>((resolve) => {
        markSpawnStarted = resolve
      })
      const closeResults: ProviderProcessCloseResult[] = [
        { root: 'exited', tree: 'unverifiable' },
        { root: 'exited', tree: 'exited' }
      ]
      const host = new ProviderRelayHost({
        runtimeDir: dir,
        appVersion: '1.0.0',
        entryPath: null,
        daemonInstance: 'reserved-start',
        platform: 'linux',
        acceptsWork: () => accepting,
        onLiveCountChanged: () => {},
        log: () => {},
        prepareDirectory: async () => ({
          directory: dir,
          spawn: () => {
            const proc = fakeManagedProcess(
              () => closeResults.shift() ?? { root: 'exited', tree: 'exited' }
            )
            proc.child.ready = ready
            markSpawnStarted()
            return proc
          },
          reaper: () => ({
            capture: async () => {},
            reap: async () => 'exited',
            treeVerdict: 'exited',
            forcedReapAttempted: false
          })
        })
      })

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const spawning = host.spawn(
        {
          command: '/usr/bin/agy',
          args: ['acp'],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec',
          spawnFence: { instance: 'reserved-start', deadlineAtMs: Date.now() + 30_000 }
        },
        'acp-shared:antigravity:attempt-retire-race',
        undefined,
        'acp-shared:antigravity'
      )
      const rejected = expect(spawning).rejects.toThrow(
        'Provider relay started but its exit is unproven'
      )
      try {
        await spawnStarted
        if (reason === 'closed admission') {
          accepting = false
          resolveReady()
        } else {
          await vi.advanceTimersByTimeAsync(15_000)
        }
        await rejected
      } finally {
        vi.useRealTimers()
      }
      // Unproven close keeps the relay indexed in the daemon while the app treats the exited relay as non-outstanding.
      const listed = host.list().relays
      expect(listed).toHaveLength(1)
      expect(listed[0].treeCloseUnproven).toBe(true)
      expect(keptProviderRelayOutstanding(listed[0])).toBe(false)
      expect(host.sessionCounts().outstandingRelays).toBe(1)

      // Once a subsequent close proves exit, the relay is removed.
      await expect(host.close(listed[0].relayId, undefined)).resolves.toBe(true)
      expect(host.list().relays).toHaveLength(0)
      await host.dispose()
    }
  )

  it('refuses a delayed reservation after its own inventory fenced the deadline, even if the clock went back', async () => {
    const preparing = Promise.withResolvers<ProviderRelayDirectory>()
    const host = new ProviderRelayHost({
      runtimeDir: '/unused',
      appVersion: '1.0.0',
      entryPath: null,
      daemonInstance: 'reserved-start',
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: () => preparing.promise
    })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const spawn = vi.fn(() => {
      throw new Error('fenced spawn was admitted')
    })
    try {
      const pending = host.spawn(
        {
          command: '/usr/bin/agy',
          args: ['acp'],
          cwd: '/unused',
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec',
          spawnFence: { instance: 'reserved-start', deadlineAtMs: now + 100 }
        },
        'reserved-chat'
      )
      clock.mockReturnValue(now + 100)
      expect(host.list(undefined, undefined, true).spawnFencedThroughMs).toBe(now + 100)
      clock.mockReturnValue(now)
      // The expired call must stop before constructing a process or a reaper.
      preparing.resolve({ directory: '/unused', spawn, reaper: spawn })
      await expect(pending).resolves.toEqual({ refused: 'unavailable' })
      expect(host.list().relays).toEqual([])
    } finally {
      clock.mockRestore()
      await host.dispose()
    }
  })

  it('waits out an in-flight close on attach and returns a non-null exit stamped closed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-attach-close-'))
    tempDirs.push(dir)

    let finishClose = (): void => {}
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          const proc = fakeManagedProcess(() => ({ root: 'exited', tree: 'exited' }))
          const listeners: Parameters<ManagedProviderProcess['onExit']>[0][] = []
          const origOnExit = proc.onExit.bind(proc)
          proc.onExit = (listener) => {
            listeners.push(listener)
            origOnExit(listener)
          }
          proc.close = () =>
            new Promise<ProviderProcessCloseResult>((resolve) => {
              finishClose = () => {
                for (const listener of listeners) {
                  listener({ code: 0, signal: null, processless: false })
                }
                proc.child.stdout.push(null)
                resolve({ root: 'exited', tree: 'exited' })
              }
            })
          return proc
        },
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'exited',
          treeVerdict: 'exited',
          forcedReapAttempted: false
        })
      })
    })

    const spawned = await host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'chat-attach-during-close',
      undefined,
      'codex-app-server'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }

    const closing = host.close(spawned.relayId, undefined)
    let attached = false
    const attaching = host
      .attach('client-1', { socket: new PassThrough() }, spawned.relayId, 0)
      .then((result) => {
        attached = true
        return result
      })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(attached).toBe(false)

    finishClose()
    const [result, closed] = await Promise.all([attaching, closing])
    expect(result.exit).toEqual({ code: 0, signal: null, closed: true })
    expect(closed).toBe(true)
    await host.dispose()
  })

  it('does not leave the relay attached when the attach stream closes during an in-flight close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-attach-closed-stream-'))
    tempDirs.push(dir)

    let finishClose = (): void => {}
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          const proc = fakeManagedProcess(() => ({ root: 'exited', tree: 'unverifiable' }))
          const listeners: Parameters<ManagedProviderProcess['onExit']>[0][] = []
          const origOnExit = proc.onExit.bind(proc)
          proc.onExit = (listener) => {
            listeners.push(listener)
            origOnExit(listener)
          }
          proc.close = () =>
            new Promise<ProviderProcessCloseResult>((resolve) => {
              finishClose = () => {
                for (const listener of listeners) {
                  listener({ code: 0, signal: null, processless: false })
                }
                proc.child.stdout.push(null)
                resolve({ root: 'exited', tree: 'unverifiable' })
              }
            })
          return proc
        },
        reaper: () => ({
          capture: async () => {},
          reap: async () => 'unverifiable',
          treeVerdict: 'unverifiable',
          forcedReapAttempted: false
        })
      })
    })

    const spawned = await host.spawn(
      {
        command: '/usr/bin/codex',
        args: ['app-server'],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'chat-attach-stream-closed-during-close',
      undefined,
      'codex-app-server'
    )
    expect('relayId' in spawned).toBe(true)
    if (!('relayId' in spawned)) {
      return
    }

    const closing = host.close(spawned.relayId, undefined)
    const socket = new PassThrough()
    const attaching = host.attach('client-1', { socket }, spawned.relayId, 0)
    await new Promise<void>((resolve) => setImmediate(resolve))

    const socketClosed = once(socket, 'close')
    socket.destroy()
    await socketClosed

    finishClose()
    await expect(attaching).rejects.toThrow('Relay attach stream closed')
    await expect(closing).resolves.toBe(false)
    const listed = host.list([spawned.relayId]).relays
    expect(listed).toHaveLength(1)
    expect(listed[0].attached).toBe(false)
    await host.dispose()
  })
})
