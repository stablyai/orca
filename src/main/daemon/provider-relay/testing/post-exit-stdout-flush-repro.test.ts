import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../../provider-process/managed-provider-process'
import { ProviderRelay } from '../provider-relay'
import type { ProviderRelayStream } from '../provider-relay-attachment'

const tempDirs: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('Suspect 5 (#54013): post-exit stdout flush with chatty surviving descendant', () => {
  it('completes post-exit stdout flush and delivers relayExit even when a surviving descendant writes every 100ms', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-post-exit-flush-'))
    tempDirs.push(dir)

    const child = Object.assign(new EventEmitter(), {
      pid: 7777,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      connected: false,
      killed: false,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: () => true
    })
    const exitListeners: ((exit: ProviderProcessExit) => void)[] = []
    let exitStatus: ProviderProcessExit | null = null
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
      onExit: (listener: (exit: ProviderProcessExit) => void) => {
        exitListeners.push(listener)
      },
      terminateTree: async () => ({ root: 'exited', tree: 'exited' }),
      close: async () => ({ root: 'exited', tree: 'exited' }),
      closeWriter: async () => ({ root: 'exited', tree: 'exited' })
    } as unknown as ManagedProviderProcess

    vi.useFakeTimers()

    const relay = new ProviderRelay({
      relayId: 'r-chatty-descendant',
      chatKey: 'chat-chatty-descendant',
      agent: 'codex-app-server',
      managed,
      spoolPath: join(dir, 'r-chatty-descendant.ndjson'),
      onSettled: () => {},
      onDetached: () => {},
      onIdleUnread: () => {}
    })

    const receivedFrames: string[] = []
    const stream: ProviderRelayStream = {
      socket: {
        destroyed: false,
        writableNeedDrain: false,
        write: (chunk) => {
          receivedFrames.push(
            typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
          )
          return true
        },
        once: () => {},
        off: () => {}
      }
    }
    await relay.attach('client-1', stream, 0)

    // Root agent exits naturally while a surviving descendant holds stdout open.
    exitStatus = { code: 0, signal: null, processless: false }
    for (const listener of exitListeners) {
      listener(exitStatus)
    }
    resolveExit()

    // Descendant writes a line every 100ms (< 250ms RELAY_POST_EXIT_FLUSH_MS) for 10 seconds.
    for (let tick = 0; tick < 100; tick++) {
      child.stdout.write(`{"descendantTick":${tick}}\n`)
      await vi.advanceTimersByTimeAsync(100)
    }

    const stdoutEnded = relay.stdoutEnded
    const sawRelayExit = receivedFrames.some((frame) => frame.includes('"relayExit"'))

    await relay.dispose()

    expect(
      { stdoutEnded, sawRelayExit },
      'post-exit stdout flush should finish within 10s and emit relayExit despite continuous descendant writes'
    ).toEqual({
      stdoutEnded: true,
      sawRelayExit: true
    })
  })
})
