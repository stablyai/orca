import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it } from 'vitest'
import type { ManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { stopProviderRelaysForCompleteQuit } from '../provider-relay-close-state'
import { ProviderRelayHost } from '../provider-relay-host'

type Exit = { code: number | null; signal: NodeJS.Signals | null }

let dir = ''
let host: ProviderRelayHost | undefined

afterEach(async () => {
  await host?.dispose()
  await rm(dir, { recursive: true, force: true })
})

/** An agent that runs until its close and then ends stdout with `lastOutput`. */
function runningAgent(lastOutput: string): ManagedProviderProcess {
  const child = Object.assign(new EventEmitter(), {
    pid: 42_420,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  const listeners: ((exit: Exit) => void)[] = []
  const exited = Promise.withResolvers<void>()
  let exitStatus: Exit | null = null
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
    exitPromise: exited.promise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: (listener: (exit: Exit) => void) => void listeners.push(listener),
    close: async () => {
      if (!exitStatus) {
        const exit = { code: 0, signal: null }
        exitStatus = exit
        child.stdout.end(lastOutput)
        listeners.forEach((listener) => listener(exit))
        exited.resolve()
      }
      return { root: 'exited', tree: 'exited' }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderRelay uses only these ManagedProviderProcess members.
  return managed as unknown as ManagedProviderProcess
}

async function startRelay(lastOutput: string) {
  dir = await mkdtemp(join(tmpdir(), 'orca-relay-complete-quit-'))
  const agent = runningAgent(lastOutput)
  const relays = (host = new ProviderRelayHost({
    runtimeDir: dir,
    appVersion: '1.0.0',
    entryPath: null,
    platform: 'linux',
    acceptsWork: () => true,
    onLiveCountChanged: () => {},
    log: () => {},
    prepareDirectory: async () => ({
      directory: dir,
      spawn: () => agent,
      reaper: () => ({
        capture: async () => {},
        reap: async () => 'exited',
        treeVerdict: 'exited',
        forcedReapAttempted: false
      })
    })
  }))
  const spawned = await relays.spawn(
    {
      command: '/usr/bin/codex',
      args: ['app-server'],
      cwd: dir,
      env: {},
      ownerExecutable: '/usr/local/bin/orca-provider-exec'
    },
    'chat-complete-quit'
  )
  if (!('relayId' in spawned)) {
    throw new Error('The relay did not start')
  }
  return { agent, relays, relayId: spawned.relayId }
}

function receivingStream() {
  const socket = new PassThrough()
  const chunks: string[] = []
  socket.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
  return { socket, received: () => chunks.join('') }
}

it.each([
  ['an exit no client has seen', '', 'relayExit'],
  ['output no client has read', '{"method":"quit/replay"}\n', 'quit/replay']
])('complete quit stops the agent but keeps %s', async (_kept, lastOutput, replayed) => {
  const { agent, relays, relayId } = await startRelay(lastOutput)
  await stopProviderRelaysForCompleteQuit(relays)
  expect(agent.rootExitObserved).toBe(true)
  expect(relays.idle()).toBe(false)

  const { socket, received } = receivingStream()
  const attached = await relays.attach('next-client', { socket }, relayId, 0)
  expect(attached.exit).not.toBeNull()
  expect(received()).toContain(replayed)
  expect(received()).toContain('relayExit')
  socket.destroy()
})

it('gives a client that takes over during the stop the real exit, never a running agent', async () => {
  const { relays, relayId } = await startRelay('')
  const first = receivingStream()
  await relays.attach('quitting-client', { socket: first.socket }, relayId, 0)

  const stopped = stopProviderRelaysForCompleteQuit(relays)
  const second = receivingStream()
  const attached = await relays.attach('next-client', { socket: second.socket }, relayId, 0)
  await stopped

  expect(attached.exit).not.toBeNull()
  expect(second.received()).toContain('relayExit')
  first.socket.destroy()
  second.socket.destroy()
})
