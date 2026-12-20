import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderRelaySpawnSpec } from '../../protocol/daemon-provider-relay-protocol'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { ProviderRelayHost } from '../provider-relay-host'

type Exit = { code: number | null; signal: NodeJS.Signals | null }

/** An agent that runs until its close, returning the configured tree verdict. */
function runningAgent(options?: {
  waitBeforeExit?: Promise<void>
  treeVerdict?: 'exited' | 'unverifiable'
}): ManagedProviderProcess {
  const verdict = options?.treeVerdict ?? 'exited'
  const child = Object.assign(new EventEmitter(), {
    pid: 42_420,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  const listeners: ((exit: Exit) => void)[] = []
  let exitStatus: Exit | null = null
  let resolveExit = (): void => {}
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve
  })
  const managed = {
    child,
    supervised: false,
    processless: false,
    get rootVerdict() {
      return exitStatus ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return exitStatus !== null
    },
    lastCloseResult: null,
    get exitStatus() {
      return exitStatus
    },
    exitPromise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: (listener: (exit: Exit) => void) => void listeners.push(listener),
    close: async () => {
      if (options?.waitBeforeExit) {
        await options.waitBeforeExit
      }
      if (!exitStatus) {
        exitStatus = { code: 0, signal: null }
        child.stdout.end()
        listeners.forEach((listener) => listener({ code: 0, signal: null }))
        resolveExit()
      }
      return { root: 'exited', tree: verdict }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay uses only these ManagedProviderProcess members.
  return managed as unknown as ManagedProviderProcess
}

describe('ProviderRelayHost.spawn for a chat that runs one agent at a time', () => {
  let dir = ''
  let host: ProviderRelayHost | undefined

  afterEach(async () => {
    await host?.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  async function start(options?: {
    waitBeforeExit?: Promise<void>
    treeVerdict?: 'exited' | 'unverifiable'
  }): Promise<{
    spawn: (chatKey: string, exclusive?: true) => ReturnType<ProviderRelayHost['spawn']>
    started: () => number
    stopAccepting: () => void
    relays: ProviderRelayHost
  }> {
    const verdict = options?.treeVerdict ?? 'exited'
    dir = await mkdtemp(join(tmpdir(), 'orca-relay-exclusive-'))
    let started = 0
    let accepting = true
    const relays = (host = new ProviderRelayHost({
      runtimeDir: dir,
      appVersion: '1.0.0',
      entryPath: null,
      platform: 'linux',
      acceptsWork: () => accepting,
      onLiveCountChanged: () => {},
      log: () => {},
      prepareDirectory: async () => ({
        directory: dir,
        spawn: () => {
          started += 1
          return runningAgent(options)
        },
        reaper: () => ({
          capture: async () => {},
          reap: async () => verdict,
          treeVerdict: verdict,
          forcedReapAttempted: false
        })
      })
    }))
    const spec: ProviderRelaySpawnSpec = {
      command: '/usr/bin/agent',
      args: [],
      cwd: dir,
      env: {},
      ownerExecutable: '/usr/local/bin/orca-provider-exec'
    }
    return {
      spawn: (chatKey, exclusive) =>
        relays.spawn(
          { ...spec, ...(exclusive ? { exclusive } : {}) },
          chatKey,
          undefined,
          'claude'
        ),
      started: () => started,
      stopAccepting: () => void (accepting = false),
      relays
    }
  }

  it('starts nothing beside an agent of the chat that is still running', async () => {
    const { spawn, started } = await start()
    expect(await spawn('chat-a', true)).toHaveProperty('relayId')

    expect(await spawn('chat-a', true)).toEqual({ refused: 'chat-running' })
    expect(started()).toBe(1)

    // Another chat, and a start that never asked for the chat to itself, are unaffected.
    expect(await spawn('chat-b', true)).toHaveProperty('relayId')
    expect(await spawn('chat-a')).toHaveProperty('relayId')
  })

  it('lets only one of two starts racing for a chat through', async () => {
    const { spawn, started } = await start()

    const results = await Promise.all([spawn('chat-a', true), spawn('chat-a', true)])

    expect(results.filter((result) => 'relayId' in result)).toHaveLength(1)
    expect(results.filter((result) => 'refused' in result)).toEqual([{ refused: 'chat-running' }])
    expect(started()).toBe(1)
  })

  it('still answers for the chat’s running agent after it stopped taking work', async () => {
    const { spawn, stopAccepting } = await start()
    expect(await spawn('chat-a', true)).toHaveProperty('relayId')
    stopAccepting()

    // `unavailable` would let the app run the agent as its own child beside the one held here.
    expect(await spawn('chat-a', true)).toEqual({ refused: 'chat-running' })
    expect(await spawn('chat-a')).toEqual({ refused: 'unavailable' })
    expect(await spawn('chat-b', true)).toEqual({
      refused: 'unavailable',
      noSpawn: 'daemon-not-accepting'
    })
  })

  it('omits noSpawn once disposal starts even while a closing relay is still exiting', async () => {
    let releaseClose = (): void => {}
    const waitBeforeExit = new Promise<void>((resolve) => {
      releaseClose = resolve
    })
    const { spawn, relays } = await start({ waitBeforeExit })
    expect(await spawn('chat-a', true)).toHaveProperty('relayId')

    const disposing = relays.dispose()
    try {
      expect(await spawn('chat-a', true)).toEqual({ refused: 'unavailable' })
      expect(await spawn('chat-b', true)).toEqual({ refused: 'unavailable' })
    } finally {
      releaseClose()
      await disposing
    }
  })

  it('omits noSpawn for a chat whose exited relay still has unproven tree cleanup', async () => {
    const { spawn, relays, stopAccepting } = await start({ treeVerdict: 'unverifiable' })
    const first = await spawn('chat-a', true)
    if (!('relayId' in first)) {
      throw new Error('first agent did not start')
    }

    expect(await relays.close(first.relayId, undefined)).toBe(false)
    stopAccepting()

    expect(await spawn('chat-a')).toEqual({ refused: 'unavailable' })
    expect(await spawn('chat-b', true)).toEqual({
      refused: 'unavailable',
      noSpawn: 'daemon-not-accepting'
    })
  })

  it('starts again once the chat’s agent has ended', async () => {
    const { spawn, relays } = await start()
    const first = await spawn('chat-a', true)
    if (!('relayId' in first)) {
      throw new Error('first agent did not start')
    }

    expect(await relays.close(first.relayId, undefined)).toBe(true)

    expect(await spawn('chat-a', true)).toHaveProperty('relayId')
  })
})
