import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../../../provider-process/provider-process-close'
import {
  forgetListedProviderRelayChat,
  keptProviderRelayOutstanding
} from '../../../provider-relay/provider-relay-launch-inventory'
import { installProviderRelayRoute } from '../../../provider-relay/provider-relay-route'
import { installProviderRelayRunGate } from '../../../provider-relay/provider-relay-run-liveness'
import { ProviderRelay } from '../provider-relay'
import { ProviderRelayCloseState } from '../provider-relay-close-state'
import { ProviderRelayHost } from '../provider-relay-host'

const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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

  it('retries and removes an expired ended provider relay once its unproven descendant tree settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-expire-unproven-'))
    tempDirs.push(dir)

    const closeResults: ProviderProcessCloseResult[] = [
      { root: 'exited', tree: 'live' },
      { root: 'exited', tree: 'live' },
      { root: 'exited', tree: 'exited' }
    ]
    const receivedGraces: (string | undefined)[] = []
    let liveCountChanges = 0
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {
        liveCountChanges += 1
      },
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          const proc = fakeManagedProcess(
            () => closeResults.shift() ?? { root: 'exited', tree: 'exited' }
          )
          const origClose = proc.close.bind(proc)
          proc.close = (tree, options) => {
            receivedGraces.push(options?.grace)
            return origClose(tree, options)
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
    try {
      const spawned = await host.spawn(
        {
          command: '/usr/bin/codex',
          args: ['app-server'],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec'
        },
        'chat-expire-unproven',
        undefined,
        'codex-app-server'
      )
      expect('relayId' in spawned).toBe(true)
      if (!('relayId' in spawned)) {
        return
      }
      const { relayId } = spawned

      await expect(host.close(relayId, undefined)).resolves.toBe(false)
      expect(host.idle()).toBe(false)
      expect(host.list([relayId]).relays[0].treeCloseUnproven).toBe(true)

      // Flush stdoutPipe's post-exit settle timer before measuring retention-driven live-count updates.
      await vi.advanceTimersByTimeAsync(60_000)
      await new Promise<void>((resolve) => setImmediate(resolve))
      const changesBeforeExpiry = liveCountChanges

      // First retention expiry: tree is still unproven -> attempts brief proof and re-arms timer.
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000 - 60_000)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(receivedGraces).toEqual([undefined, 'brief'])
      expect(host.idle()).toBe(false)
      expect(host.list([relayId]).relays).toHaveLength(1)
      expect(liveCountChanges).toBe(changesBeforeExpiry)

      // Second retention expiry: tree is proven exited -> removes relay and notifies host idle.
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(receivedGraces).toEqual([undefined, 'brief', 'brief'])
      expect(host.list([relayId]).relays).toHaveLength(0)
      expect(host.idle()).toBe(true)
      expect(liveCountChanges).toBe(changesBeforeExpiry + 1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      await host.dispose()
    }
  })

  it('removes an already-settled ended provider relay on retention expiry without calling close', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-expire-settled-'))
    tempDirs.push(dir)

    let emitExit = (): void => {}
    let closeCalls = 0
    let liveCountChanges = 0
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {
        liveCountChanges += 1
      },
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
          proc.close = async () => {
            closeCalls += 1
            return { root: 'exited', tree: 'exited' }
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
    try {
      const spawned = await host.spawn(
        {
          command: '/usr/bin/codex',
          args: ['app-server'],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec'
        },
        'chat-expire-settled',
        undefined,
        'codex-app-server'
      )
      expect('relayId' in spawned).toBe(true)
      if (!('relayId' in spawned)) {
        return
      }
      const { relayId } = spawned

      emitExit()
      await vi.advanceTimersByTimeAsync(60_000)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.idle()).toBe(false)
      expect(host.list([relayId]).relays[0].treeCloseUnproven).toBeUndefined()
      const changesBeforeExpiry = liveCountChanges

      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000 - 60_000)
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(closeCalls).toBe(0)
      expect(host.list([relayId]).relays).toHaveLength(0)
      expect(host.idle()).toBe(true)
      expect(liveCountChanges).toBe(changesBeforeExpiry + 1)
    } finally {
      await host.dispose()
    }
  })

  it('keeps closeState unsettled when an in-flight close rejects without proving tree exit', async () => {
    const state = new ProviderRelayCloseState()
    const managed = fakeManagedProcess(() => ({ root: 'exited', tree: 'exited' }))
    managed.close = async () => {
      throw new Error('reap failed')
    }
    const tree = {
      capture: async () => {},
      reap: async () => 'unverifiable' as const,
      treeVerdict: 'unverifiable' as const
    }

    const first = state.close(true, managed, tree)
    const waited = state.waitForClose()
    await expect(first).rejects.toThrow('reap failed')
    await waited
    expect(state.settled).toBe(false)
    expect(state.treeCloseUnproven).toBe(true)

    await expect(state.close(false, managed, tree)).rejects.toThrow('reap failed')
    expect(state.settled).toBe(false)
    expect(state.treeCloseUnproven).toBe(true)
  })

  it('keeps closeState settled when a close on an already-settled dead relay rejects', async () => {
    const state = new ProviderRelayCloseState()
    const managed = fakeManagedProcess(() => ({ root: 'exited', tree: 'exited' }))
    managed.close = async () => {
      throw new Error('reap failed')
    }
    const tree = {
      capture: async () => {},
      reap: async () => 'unverifiable' as const,
      treeVerdict: 'unverifiable' as const
    }

    await expect(state.close(false, managed, tree)).rejects.toThrow('reap failed')
    expect(state.settled).toBe(true)
    expect(state.treeCloseUnproven).toBe(false)
  })

  it('does not remove an expired relay when an overlapping in-flight host.close() rejects without proving tree exit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-expire-reject-'))
    tempDirs.push(dir)

    let emitExit = (): void => {}
    let rejectFirstClose = (_error: Error): void => {}
    let closeCount = 0
    const receivedGraces: (string | undefined)[] = []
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
          proc.close = (_tree, options) => {
            closeCount += 1
            receivedGraces.push(options?.grace)
            if (closeCount === 1) {
              return new Promise<ProviderProcessCloseResult>((_resolve, reject) => {
                rejectFirstClose = reject
              })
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
    try {
      const spawned = await host.spawn(
        {
          command: '/usr/bin/codex',
          args: ['app-server'],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec'
        },
        'chat-expire-reject',
        undefined,
        'codex-app-server'
      )
      expect('relayId' in spawned).toBe(true)
      if (!('relayId' in spawned)) {
        return
      }
      const { relayId } = spawned

      const closePromise = host.close(relayId, undefined)
      emitExit()
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(receivedGraces).toEqual([undefined])

      rejectFirstClose(new Error('reap crashed'))
      await expect(closePromise).rejects.toThrow('reap crashed')
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(host.idle()).toBe(false)
      expect(host.list([relayId]).relays[0].treeCloseUnproven).toBe(true)

      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(receivedGraces).toEqual([undefined, 'brief'])
      expect(host.idle()).toBe(true)
      expect(host.list([relayId]).relays).toHaveLength(0)
    } finally {
      await host.dispose()
    }
  })

  it('removes an expired unproven relay once tree exit is proven without draining exit or logging relay-close-unproven', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-expire-nodrain-'))
    tempDirs.push(dir)

    const closeResults: ProviderProcessCloseResult[] = [
      { root: 'exited', tree: 'live' },
      { root: 'exited', tree: 'exited' }
    ]
    const logs: { event: string; details?: Record<string, unknown> }[] = []
    const host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: (event, details) => logs.push({ event, details }),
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
    try {
      const spawned = await host.spawn(
        {
          command: '/usr/bin/codex',
          args: ['app-server'],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec'
        },
        'chat-expire-nodrain',
        undefined,
        'codex-app-server'
      )
      expect('relayId' in spawned).toBe(true)
      if (!('relayId' in spawned)) {
        return
      }
      const { relayId } = spawned

      await expect(host.close(relayId, undefined)).resolves.toBe(false)
      logs.length = 0
      const drainSpy = vi.spyOn(ProviderRelay.prototype, 'drainExitForClose')

      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(drainSpy).not.toHaveBeenCalled()
      expect(host.idle()).toBe(true)
      expect(host.list([relayId]).relays).toHaveLength(0)
      expect(logs.some((entry) => entry.event === 'relay-closed')).toBe(true)
      expect(
        logs.some(
          (entry) =>
            entry.event === 'relay-close-unproven' && entry.details?.treeCloseUnproven === false
        )
      ).toBe(false)
    } finally {
      await host.dispose()
    }
  })

  it.each(['cap', 'cap-finished'] as const)(
    're-arms an expired %s unproven relay on the 24h retry interval instead of 7d',
    async (stoppedBy) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const dir = await mkdtemp(join(tmpdir(), `orca-relay-host-expire-${stoppedBy}-`))
      tempDirs.push(dir)

      const closeResults: ProviderProcessCloseResult[] = [
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'live' },
        { root: 'exited', tree: 'exited' }
      ]
      const receivedGraces: (string | undefined)[] = []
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
            const proc = fakeManagedProcess(
              () => closeResults.shift() ?? { root: 'exited', tree: 'exited' }
            )
            const origClose = proc.close.bind(proc)
            proc.close = (tree, options) => {
              receivedGraces.push(options?.grace)
              return origClose(tree, options)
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
      try {
        const spawned = await host.spawn(
          {
            command: '/usr/bin/codex',
            args: ['app-server'],
            cwd: dir,
            env: {},
            ownerExecutable: '/usr/local/bin/orca-provider-exec'
          },
          `chat-expire-${stoppedBy}`,
          undefined,
          'codex-app-server'
        )
        expect('relayId' in spawned).toBe(true)
        if (!('relayId' in spawned)) {
          return
        }
        const { relayId } = spawned
        const relays: unknown = Reflect.get(host, 'relays')
        if (!(relays instanceof Map)) {
          throw new Error('expected relays map')
        }
        const relay: unknown = relays.get(relayId)
        if (!(relay instanceof ProviderRelay)) {
          throw new Error('expected ProviderRelay instance')
        }
        relay.stoppedBy = stoppedBy

        await expect(host.close(relayId, undefined)).resolves.toBe(false)
        await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000 - 1)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(receivedGraces).toEqual([undefined])

        await vi.advanceTimersByTimeAsync(1)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(receivedGraces).toEqual([undefined, 'brief'])
        expect(host.idle()).toBe(false)

        await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000 - 1)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(receivedGraces).toEqual([undefined, 'brief'])

        await vi.advanceTimersByTimeAsync(1)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(receivedGraces).toEqual([undefined, 'brief', 'brief'])
        expect(host.idle()).toBe(true)
        expect(host.list([relayId]).relays).toHaveLength(0)
      } finally {
        await host.dispose()
      }
    }
  )
})
