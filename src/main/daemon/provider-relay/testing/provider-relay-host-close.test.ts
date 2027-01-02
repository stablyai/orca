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
import { ProviderRelayCloseState } from '../provider-relay-close-state'
import { ProviderRelayHost } from '../provider-relay-host'
import { PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL } from '../../../provider-process/provider-process-supervisor'

const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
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

      // First expiry: the tree is still unproven, so the relay stays and is retried a day later.
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.idle()).toBe(false)
      expect(host.list([relayId]).relays).toHaveLength(1)

      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.list([relayId]).relays).toHaveLength(0)
      expect(host.idle()).toBe(true)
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

  it('does not remove an expired relay when an overlapping in-flight host.close() rejects without proving tree exit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-expire-reject-'))
    tempDirs.push(dir)

    let emitExit = (): void => {}
    let rejectFirstClose = (_error: Error): void => {}
    let firstClose = true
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
            if (firstClose) {
              firstClose = false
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

      rejectFirstClose(new Error('reap crashed'))
      await expect(closePromise).rejects.toThrow('reap crashed')
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(host.idle()).toBe(false)
      expect(host.list([relayId]).relays[0].treeCloseUnproven).toBe(true)

      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(host.idle()).toBe(true)
      expect(host.list([relayId]).relays).toHaveLength(0)
    } finally {
      await host.dispose()
    }
  })

  const makeShutdownRelayHost = (
    dir: string,
    spawn: () => ManagedProviderProcess,
    capture: () => Promise<void> = async () => {}
  ): ProviderRelayHost =>
    new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => true,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn,
        reaper: () => ({
          capture,
          reap: async () => 'exited',
          treeVerdict: 'exited',
          forcedReapAttempted: false
        })
      })
    })

  const makeSignalableProcess = (options: {
    supervised: boolean
    exitOnSignal?: NodeJS.Signals
    onSignal?: (signal: NodeJS.Signals | number | undefined) => void
    close?: () => Promise<ProviderProcessCloseResult>
    waitForClaudeRefresh?: () => Promise<void>
  }): ManagedProviderProcess => {
    const proc = fakeManagedProcess(() => ({ root: 'exited', tree: 'exited' }))
    const exitListeners: Parameters<ManagedProviderProcess['onExit']>[0][] = []
    const origOnExit = proc.onExit.bind(proc)
    let resolveExit = (): void => {}
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    proc.onExit = (listener) => {
      exitListeners.push(listener)
      origOnExit(listener)
    }
    Object.assign(proc, {
      supervised: options.supervised,
      exitPromise,
      ...(options.close ? { close: options.close } : {})
    })
    Object.assign(proc.child, {
      ...(options.waitForClaudeRefresh
        ? { waitForClaudeRefresh: options.waitForClaudeRefresh }
        : {}),
      kill: (signal?: NodeJS.Signals | number) => {
        options.onSignal?.(signal)
        if (options.exitOnSignal && signal === options.exitOnSignal) {
          for (const listener of exitListeners) {
            listener({ code: 0, signal: options.exitOnSignal, processless: false })
          }
          resolveExit()
        }
        return true
      }
    })
    return proc
  }

  it('stops supervised POSIX relays on SIGTERM without login wait, leaving unsupervised untouched', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-shutdown-term-'))
    tempDirs.push(dir)

    const supervisedSignals: (NodeJS.Signals | number | undefined)[] = []
    const waitForClaudeRefresh = vi.fn(() => new Promise<void>(() => {}))
    const supervisedClose = vi.fn(
      async (): Promise<ProviderProcessCloseResult> => ({ root: 'exited', tree: 'exited' })
    )
    const unsupervisedClose = vi.fn(
      async (): Promise<ProviderProcessCloseResult> => ({ root: 'exited', tree: 'exited' })
    )
    const unsupervisedKill = vi.fn()
    const capture = vi.fn(async () => {})
    let spawnCount = 0

    const host = makeShutdownRelayHost(
      dir,
      () => {
        spawnCount += 1
        return spawnCount === 1
          ? makeSignalableProcess({
              supervised: true,
              exitOnSignal: 'SIGTERM',
              onSignal: (signal) => supervisedSignals.push(signal),
              close: supervisedClose,
              waitForClaudeRefresh
            })
          : makeSignalableProcess({
              supervised: false,
              onSignal: unsupervisedKill,
              close: unsupervisedClose
            })
      },
      capture
    )

    const spec = {
      command: '/usr/bin/claude',
      args: [],
      cwd: dir,
      env: {},
      ownerExecutable: '/usr/local/bin/orca-provider-exec'
    }
    const first = await host.spawn(spec, 'chat-shutdown-supervised', undefined, 'claude-code')
    const second = await host.spawn(spec, 'chat-shutdown-unsupervised', undefined, 'claude-code')
    expect('relayId' in first && 'relayId' in second).toBe(true)

    await host.dispose()

    expect(supervisedSignals).toEqual(['SIGTERM'])
    expect(waitForClaudeRefresh).not.toHaveBeenCalled()
    expect(capture).not.toHaveBeenCalled()
    expect(supervisedClose).not.toHaveBeenCalled()
    expect(unsupervisedClose).toHaveBeenCalledTimes(1)
    expect(unsupervisedKill).not.toHaveBeenCalled()
  })

  it('escalates supervised POSIX relays to SIGUSR2 reap during dispose when SIGTERM is ignored', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-relay-host-shutdown-reap-'))
    tempDirs.push(dir)

    const signals: (NodeJS.Signals | number | undefined)[] = []
    const host = makeShutdownRelayHost(dir, () =>
      makeSignalableProcess({
        supervised: true,
        exitOnSignal: PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL,
        onSignal: (signal) => signals.push(signal)
      })
    )
    const spawned = await host.spawn(
      {
        command: '/usr/bin/claude',
        args: [],
        cwd: dir,
        env: {},
        ownerExecutable: '/usr/local/bin/orca-provider-exec'
      },
      'chat-shutdown-escalate',
      undefined,
      'claude-code'
    )
    expect('relayId' in spawned).toBe(true)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const disposing = host.dispose()
      expect(signals).toEqual(['SIGTERM'])
      await vi.advanceTimersByTimeAsync(1_000)
      await disposing
      expect(signals).toEqual(['SIGTERM', PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL])
    } finally {
      vi.useRealTimers()
    }
  })
})
