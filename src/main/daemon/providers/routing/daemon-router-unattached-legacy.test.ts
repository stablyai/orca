// A daemon sends a PTY's exit only to the client attached to it. Sessions a previous app run left
// in worktrees not opened since stay unattached, so their last exit never reaches this router.
import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonPtyRouter } from './daemon-pty-router'

const CURRENT = PROTOCOL_VERSION
const LEGACY = PROTOCOL_VERSION - 1

function subprocess(): SubprocessHandle & { exit(): void } {
  let onExit: ((code: number) => void) | undefined
  const exit = (): void => onExit?.(0)
  return {
    pid: 44445,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill: exit,
    forceKill: exit,
    terminateOwnedTree: () => 'unavailable',
    signal() {},
    onData() {},
    onExit(callback) {
      onExit = callback
    },
    dispose() {},
    exit
  }
}

describe.skipIf(process.platform === 'win32')('legacy sessions this client never attached', () => {
  const dirs: string[] = []
  const servers: DaemonServer[] = []
  const adapters: DaemonPtyAdapter[] = []
  const routers: DaemonPtyRouter[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const router of routers.splice(0)) {
      router.disposeRouterOnly()
    }
    for (const adapter of adapters.splice(0)) {
      await adapter.disconnectOnly()
    }
    for (const server of servers.splice(0)) {
      await server.shutdown()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function client(socketPath: string, tokenPath: string, protocolVersion: number) {
    const adapter = new DaemonPtyAdapter({ socketPath, tokenPath, protocolVersion })
    adapters.push(adapter)
    return adapter
  }

  async function daemon(version: number) {
    const dir = mkdtempSync(join(tmpdir(), 'orca-unattached-legacy-'))
    dirs.push(dir)
    const socketPath = getDaemonSocketPath(dir, version)
    const tokenPath = join(dir, 'token')
    const children: ReturnType<typeof subprocess>[] = []
    let stopped = false
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      protocolVersion: version,
      onIdleShutdown: () => {
        stopped = true
      },
      spawnSubprocess: () => {
        const child = subprocess()
        children.push(child)
        return child
      }
    })
    servers.push(server)
    await server.start()
    return {
      dir,
      children,
      isStopped: () => stopped,
      expectStopped: () => vi.waitFor(() => expect(stopped).toBe(true), { timeout: 1_500 }),
      // A previous app run starts the session, then quits without closing it.
      leaveSessionFromPreviousRun: async (sessionId: string) => {
        const previous = client(socketPath, tokenPath, version)
        await previous.spawn({ sessionId, cols: 80, rows: 24, cwd: dir })
        await previous.disconnectOnly()
      },
      client: () => client(socketPath, tokenPath, version)
    }
  }

  async function mount(sessionIds = ['left-open']) {
    const current = await daemon(CURRENT)
    const legacy = await daemon(LEGACY)
    for (const sessionId of sessionIds) {
      await legacy.leaveSessionFromPreviousRun(sessionId)
    }
    const legacyAdapter = legacy.client()
    const router = new DaemonPtyRouter({ current: current.client(), legacy: [legacyAdapter] })
    routers.push(router)
    const exits: string[] = []
    router.onExit((event) => exits.push(event.id))
    await router.discoverLegacySessions()
    expect(legacy.isStopped()).toBe(false)
    expect(legacyAdapter.hasRetiredForIdle()).toBe(false)
    return { legacy, legacyAdapter, router, exits }
  }

  it('control: retires the host after an exit it receives because it attached the session', async () => {
    const { legacy, router, exits } = await mount()
    await router.spawn({ sessionId: 'left-open', cols: 80, rows: 24, cwd: legacy.dir })

    legacy.children[0].exit()

    await vi.waitFor(() => expect(exits).toEqual(['left-open']))
    await legacy.expectStopped()
  })

  it('retires the host once a full inventory lists none of its unattached sessions', async () => {
    const { legacy, legacyAdapter, router, exits } = await mount(['first', 'second'])
    const recheck = vi.spyOn(legacyAdapter, 'listSessionsAndRelays')

    legacy.children[0].exit()
    await vi.waitFor(async () => expect(await legacyAdapter.listSessions()).toHaveLength(1))
    recheck.mockClear()
    await router.listProcesses()

    // A host the inventory still lists a session on costs no retirement round trip.
    expect(recheck).not.toHaveBeenCalled()
    expect(legacyAdapter.hasRetiredForIdle()).toBe(false)

    legacy.children[1].exit()
    await vi.waitFor(async () => expect(await legacyAdapter.listSessions()).toEqual([]))
    await router.listProcesses()

    expect(exits).toEqual([])
    await legacy.expectStopped()
    expect(router.getLegacyAdapters()).toEqual([])
  })

  it('lets two readers share the inventory that forgets an unattached session', async () => {
    const { legacy, legacyAdapter, router } = await mount()
    legacy.children[0].exit()
    await vi.waitFor(async () => expect(await legacyAdapter.listSessions()).toEqual([]))

    // The first reader forgets the route; the second must still accept the same inventory.
    await expect(Promise.all([router.listProcesses(), router.listProcesses()])).resolves.toEqual([
      [],
      []
    ])
    await legacy.expectStopped()
  })

  // An attached session's exit is queued on the stream socket and can trail the inventory reply.
  function holdExitEvents(sessionId: string) {
    const held: (() => void)[] = []
    let holding = true
    const onEvent = DaemonClient.prototype.onEvent
    vi.spyOn(DaemonClient.prototype, 'onEvent').mockImplementation(function (
      this: DaemonClient,
      listener
    ) {
      return onEvent.call(this, (event) => {
        if (holding && isExitOf(event, sessionId)) {
          held.push(() => listener(event))
        } else {
          listener(event)
        }
      })
    })
    return () => {
      holding = false
      for (const deliver of held.splice(0)) {
        deliver()
      }
    }
  }

  function isExitOf(event: unknown, sessionId: string): boolean {
    return (
      typeof event === 'object' &&
      event !== null &&
      'event' in event &&
      event.event === 'exit' &&
      'sessionId' in event &&
      event.sessionId === sessionId
    )
  }

  /** Resolves once every retirement round trip started on the adapter so far has been answered. */
  function retirementAttempts(adapter: DaemonPtyAdapter): () => Promise<void> {
    const probes = [
      vi.spyOn(adapter, 'listSessionsAndRelays'),
      vi.spyOn(adapter, 'requestIdleRetirement')
    ]
    return async () => {
      for (const probe of probes) {
        await Promise.allSettled(probe.mock.results.map((result) => result.value))
      }
      await new Promise(setImmediate)
    }
  }

  it('leaves an attached session to its exit event when the inventory gets there first', async () => {
    const deliverExits = holdExitEvents('left-open')
    const { legacy, legacyAdapter, router, exits } = await mount()
    await router.spawn({ sessionId: 'left-open', cols: 80, rows: 24, cwd: legacy.dir })
    const settled = retirementAttempts(legacyAdapter)

    legacy.children[0].exit()
    await vi.waitFor(async () => expect(await legacyAdapter.listSessions()).toEqual([]))
    await router.listProcesses()
    await settled()
    deliverExits()

    expect(exits).toEqual(['left-open'])
    await legacy.expectStopped()
  })

  it('leaves a closed attached session to its exit event', async () => {
    const deliverExits = holdExitEvents('left-open')
    const { legacy, legacyAdapter, router, exits } = await mount()
    await router.spawn({ sessionId: 'left-open', cols: 80, rows: 24, cwd: legacy.dir })
    const settled = retirementAttempts(legacyAdapter)

    await router.shutdown('left-open', { immediate: true })
    await settled()
    deliverExits()

    expect(exits).toEqual(['left-open'])
    await legacy.expectStopped()
  })

  // Closing the attached session drops its route before its exit arrives; the host is still owed it.
  type EndUnattached = (
    router: DaemonPtyRouter,
    legacy: { children: { exit(): void }[] }
  ) => unknown
  it.each<[string, EndUnattached]>([
    ['a close', (router) => router.shutdown('left-open', { immediate: true })],
    [
      'an inventory',
      async (router, legacy) => {
        legacy.children[1].exit()
        await vi.waitFor(async () => expect(await router.listProcesses()).toEqual([]))
      }
    ]
  ])('keeps a closed attached session exit when %s ends the unattached one', async (_, end) => {
    const deliverExits = holdExitEvents('attached')
    const { legacy, legacyAdapter, router, exits } = await mount(['attached', 'left-open'])
    await router.spawn({ sessionId: 'attached', cols: 80, rows: 24, cwd: legacy.dir })
    const settled = retirementAttempts(legacyAdapter)

    await router.shutdown('attached', { immediate: true })
    await end(router, legacy)
    await settled()
    deliverExits()

    expect(exits).toEqual(['attached'])
    await legacy.expectStopped()
  })

  it('retires the host after this client closes its last unattached session', async () => {
    const { legacy, router, exits } = await mount()

    await router.shutdown('left-open', { immediate: true })

    expect(exits).toEqual([])
    await legacy.expectStopped()
    expect(router.getLegacyAdapters()).toEqual([])
  })
})
