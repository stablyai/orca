import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { vi } from 'vitest'
import { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import { DaemonRelayServer } from '../../daemon/server/daemon-relay-server'
import { DaemonServer } from '../../daemon/server/daemon-server'
import type { DaemonServerOptions } from '../../daemon/server/daemon-server-options'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../daemon/launch/daemon-spawner'
import type { ProviderRelaySpawnResult } from '../../daemon/protocol/daemon-provider-relay-protocol'
import type {
  ManagedProviderProcess,
  ProviderProcessExit
} from '../../provider-process/managed-provider-process'
import { prepareProviderRelayDirectory } from '../../daemon/provider-relay/provider-relay-directory'
import type { DescendantTreeVerdict } from '../../pty/process-retirement/pty-descendant-exit-verification'

vi.mock('../../daemon/provider-relay/provider-relay-directory', () => ({
  prepareProviderRelayDirectory: vi.fn()
}))

function fixtureProvider(tree: DescendantTreeVerdict) {
  const child = Object.assign(new EventEmitter(), {
    pid: 42_420,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  let exit: ProviderProcessExit | null = null
  let onExit: ((status: ProviderProcessExit) => void) | undefined
  const finish = () => {
    exit ??= { code: 0, signal: null, processless: false }
    onExit?.(exit)
    onExit = undefined
  }
  const process = {
    child,
    get rootVerdict() {
      return exit ? 'exited' : 'live'
    },
    get exitStatus() {
      return exit
    },
    onExit: (listener: typeof onExit) => {
      onExit = listener
    },
    stderrTail: () => '',
    close: async () => {
      finish()
      child.stdout.end()
      return { root: 'exited', tree }
    }
  }
  return {
    child,
    finish,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay only reads the members above.
    process: process as unknown as ManagedProviderProcess
  }
}

export async function createRelayCensusDaemon(
  protocolVersion = PROTOCOL_VERSION,
  spawnSubprocess?: DaemonServerOptions['spawnSubprocess']
) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-relay-census-'))
  const listeners = new Set<() => Promise<void>>()
  async function start(launchNonce = randomUUID()) {
    const socketPath = getDaemonSocketPath(dir, protocolVersion)
    const tokenPath = getDaemonTokenPath(dir, protocolVersion)
    const pidPath = getDaemonPidPath(dir, protocolVersion)
    const idle = Promise.withResolvers<void>()
    const providers = new Map<string, ReturnType<typeof fixtureProvider>>()
    const prepared: Awaited<ReturnType<typeof prepareProviderRelayDirectory>> = {
      directory: dir,
      spawn: ({ args }) => {
        const provider = providers.get(args[0])
        if (!provider) {
          throw new Error('Unexpected fixture provider')
        }
        return provider.process
      },
      reaper: () => ({
        capture: async () => {},
        reap: async () => 'exited',
        treeVerdict: 'exited',
        forcedReapAttempted: false
      })
    }
    let now = 0
    let timer: { due: number; fire: () => void } | null = null
    const clock = {
      now: () => now,
      setTimeout(fire: () => void, delay: number) {
        return (timer = { due: now + delay, fire })
      },
      clearTimeout(handle: unknown) {
        if (handle === timer) {
          timer = null
        }
      }
    }
    const options = {
      socketPath,
      tokenPath,
      pidPath,
      protocolVersion,
      launchNonce,
      initialAdoptionTestConfig: { clock, timeoutMs: 120_000 },
      onIdleShutdown: idle.resolve
    }
    const server = spawnSubprocess
      ? new DaemonServer({ ...options, spawnSubprocess })
      : new DaemonRelayServer(options)
    let adapter: DaemonPtyAdapter | undefined
    let client: ReturnType<DaemonPtyAdapter['getProviderRelayClient']>
    let stopping: Promise<void> | undefined
    const stop = (): Promise<void> =>
      (stopping ??= Promise.resolve()
        .then(() => adapter?.disconnectOnly())
        .finally(() => server.shutdown())
        .finally(() => listeners.delete(stop)))
    try {
      await server.start()
      // The test owns its listener in the runner process. Discovery must hold its live endpoint.
      await writeFile(pidPath, JSON.stringify({ pid: 0, launchNonce }))
      adapter = new DaemonPtyAdapter({ socketPath, tokenPath, protocolVersion })
      await adapter.establishLifecycleLease()
      client = adapter.getProviderRelayClient()
      if (!client) {
        throw new Error('Fixture has no relay client')
      }
    } catch (error) {
      await stop().catch((cleanupError) => {
        throw new AggregateError([error, cleanupError], 'Relay fixture startup and cleanup failed')
      })
      throw error
    }
    listeners.add(stop)
    return {
      adapter,
      client,
      launchNonce,
      idled: idle.promise,
      advanceLifecycle(ms: number) {
        now += ms
        if (timer && timer.due <= now) {
          const { fire } = timer
          timer = null
          fire()
        }
      },
      async spawn(chatKey: string, tree: DescendantTreeVerdict = 'exited') {
        const provider = fixtureProvider(tree)
        providers.set(chatKey, provider)
        // The first spawn loads the directory lazily, even when other fixture daemons have started.
        vi.mocked(prepareProviderRelayDirectory).mockResolvedValue(prepared)
        const reply = await client.request<ProviderRelaySpawnResult>('relaySpawn', {
          spec: {
            command: process.execPath,
            args: [chatKey],
            cwd: dir,
            env: {},
            ownerExecutable: join(dir, 'orca-provider-exec')
          },
          chatKey
        })
        if (!('relayId' in reply)) {
          throw new Error(`Fixture could not start relay: ${JSON.stringify(reply)}`)
        }
        return {
          relayId: reply.relayId,
          write: (line: string) => {
            provider.child.stdout.write(line)
          },
          exit: provider.finish,
          endOutput: () => provider.child.stdout.end()
        }
      },
      stop
    }
  }
  return {
    dir,
    start,
    async remove() {
      try {
        const results = await Promise.allSettled([...listeners].map((stop) => stop()))
        const failures = results.filter((result) => result.status === 'rejected')
        if (failures.length > 0) {
          throw new AggregateError(
            failures.map(({ reason }) => reason),
            'Relay fixture shutdown failed'
          )
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  }
}
