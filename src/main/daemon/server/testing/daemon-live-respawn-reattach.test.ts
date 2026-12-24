import '../../pty-subprocess/testing/mock-descendant-sweep'
import { once } from 'node:events'
import { mkdtempSync, renameSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { attachPtyFromRuntimeController } from '../../../ipc/pty/runtime/operations'
import type { PtyRuntimeControllerDeps } from '../../../ipc/pty/runtime/controller-deps'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { clearProviderPtyState } from '../../../ipc/pty/provider/state-cleanup'
import { PtyWriteUnavailableError } from '../../../providers/pty/write-unavailable-error'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { DaemonRequest } from '../../protocol/daemon-rpc-contract'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { LocalPtyProviderChangedError } from '../../providers/lifecycle/daemon-restart-state'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonServer } from '../daemon-server'

const SESSION_IDS = Array.from({ length: 24 }, (_, index) => `live-${index}`)
const STALLED_ID = 'stalled-create'

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function outputSubprocess(outputs: ((data: string) => void)[]): SubprocessHandle {
  let onExit: ((code: number) => void) | null = null
  const exit = (): void => onExit?.(0)
  return {
    pid: 45103,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill: exit,
    terminateOwnedTree: () => 'unavailable' as const,
    forceKill: exit,
    signal() {},
    onData: (callback) => void outputs.push(callback),
    onExit(callback) {
      onExit = callback
    },
    dispose() {}
  }
}

type RequestAnswer = Promise<unknown> | undefined

/** Lets a test answer chosen requests itself, as a daemon too loaded to serve them would. */
function overrideRequests(
  server: DaemonServer,
  answer: (type: string, sessionId: string) => RequestAnswer
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test overrides DaemonServer's private request router.
  const { requestRouter } = server as unknown as {
    requestRouter: { route: (clientId: string, request: DaemonRequest) => Promise<unknown> }
  }
  const route = requestRouter.route.bind(requestRouter)
  requestRouter.route = (clientId, request) =>
    ('payload' in request && request.payload && 'sessionId' in request.payload
      ? answer(request.type, request.payload.sessionId)
      : undefined) ?? route(clientId, request)
}

it.skipIf(process.platform === 'win32').each([
  { when: 'without any input', typesDuringRespawn: false, failsReattachOf: null },
  {
    when: 'when input arrives during the respawn',
    typesDuringRespawn: true,
    failsReattachOf: null
  },
  {
    when: 'on the next input when one re-attach fails',
    typesDuringRespawn: false,
    failsReattachOf: SESSION_IDS[5]
  }
])(
  'streams every session again after a stalled create replaces the connection to a live daemon, $when',
  async ({ typesDuringRespawn, failsReattachOf }) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-live-respawn-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    const outputs: ((data: string) => void)[] = []
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      spawnSubprocess: () => outputSubprocess(outputs),
      hostTerminalLedgerDir: join(dir, 'terminals')
    })
    await server.start()
    cleanups.push(() => server.shutdown())

    let respawns = 0
    const adapter = new DaemonPtyAdapter({
      socketPath,
      tokenPath,
      // The daemon survives, but refuses connections until the relaunch check has adopted it.
      respawn: async () => {
        respawns++
        renameSync(socketPath, `${socketPath}.away`)
        // Refused after any attach that did not wait for this respawn.
        await once(connect(socketPath), 'connect').catch(() => {})
        if (typesDuringRespawn) {
          expect(() => adapter.write(SESSION_IDS[0], 'x')).toThrow(PtyWriteUnavailableError)
        }
        renameSync(`${socketPath}.away`, socketPath)
      }
    })
    cleanups.push(() => adapter.dispose())

    const runtime = new OrcaRuntimeService()
    const previousProvider = getLocalPtyProvider()
    setLocalPtyProvider(adapter)
    cleanups.push(() => {
      setLocalPtyProvider(previousProvider)
      SESSION_IDS.forEach((id) => clearProviderPtyState(id, { exitProven: true }))
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the headless attach path reads only the runtime.
    const deps = { runtime } as unknown as PtyRuntimeControllerDeps
    runtime.setPtyController({
      write: (id, data) => adapter.write(id, data),
      kill: () => true,
      getForegroundProcess: (id) => adapter.getForegroundProcess(id),
      hasPty: (id) => adapter.hasPty(id),
      attach: (id) => attachPtyFromRuntimeController(deps, id)
    })
    const noticedIds: string[] = []
    adapter.onWriteUnavailable(({ id, lostConnection }) => {
      noticedIds.push(id)
      runtime.notePtyEndpointLoss(id, lostConnection)
    })
    const received = new Map<string, string>()
    adapter.onData(({ id, data }) => received.set(id, (received.get(id) ?? '') + data))

    for (const id of SESSION_IDS) {
      await adapter.spawn({ sessionId: id, cols: 80, rows: 24 })
      runtime.registerPty(id, 'repo-1::/workspace', null)
    }

    let reattachFailures = failsReattachOf ? 1 : 0
    overrideRequests(server, (type, sessionId) => {
      if (sessionId === STALLED_ID) {
        return new Promise(() => {})
      }
      return type === 'getSize' && sessionId === failsReattachOf && reattachFailures-- > 0
        ? Promise.reject(new Error('Daemon is busy'))
        : undefined
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const stalled = adapter
      .spawn({ sessionId: STALLED_ID, cols: 80, rows: 24 })
      .catch((error: unknown) => error)
    for (let elapsedMs = 0; respawns === 0 && elapsedMs < 60_000; elapsedMs += 250) {
      await vi.advanceTimersByTimeAsync(250)
      await new Promise((resolve) => setImmediate(resolve))
    }
    vi.useRealTimers()
    expect(respawns).toBe(1)

    const expectSilentSessions = (ids: string[]): Promise<void> =>
      expect
        .poll(
          () => {
            outputs.forEach((emit) => emit('still-streaming'))
            return SESSION_IDS.filter((id) => !received.get(id)?.includes('still-streaming'))
          },
          { timeout: 3_000 }
        )
        .toEqual(ids)
    await expectSilentSessions(failsReattachOf ? [failsReattachOf] : [])
    expect(noticedIds).toEqual(SESSION_IDS)
    if (failsReattachOf) {
      expect(() => adapter.write(failsReattachOf, 'x')).toThrow(PtyWriteUnavailableError)
      await expectSilentSessions([])
      expect(noticedIds).toEqual([...SESSION_IDS, failsReattachOf])
    }
    expect(respawns).toBe(1)
    adapter.dispose()
    await stalled
  }
)

it.skipIf(process.platform === 'win32')(
  'does not report live shells as lost when another daemon took over the endpoint',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-live-respawn-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'daemon.token')
    const startServer = async (launchNonce: string): Promise<DaemonServer> => {
      const server = new DaemonServer({
        socketPath,
        tokenPath,
        launchNonce,
        startedAtMs: Date.now(),
        spawnSubprocess: () => outputSubprocess([]),
        hostTerminalLedgerDir: join(dir, 'terminals')
      })
      await server.start()
      cleanups.push(() => server.shutdown())
      return server
    }
    const first = await startServer('first')
    const adapter = new DaemonPtyAdapter({
      socketPath,
      tokenPath,
      respawn: async () => {
        rmSync(socketPath)
        await startServer('second')
      }
    })
    cleanups.push(() => adapter.dispose())
    const reported: string[] = []
    adapter.onExit(({ id }) => reported.push(id))
    adapter.onWriteUnavailable(({ id }) => reported.push(id))
    await adapter.spawn({ sessionId: 'live', cols: 80, rows: 24 })

    overrideRequests(first, (type, sessionId) =>
      type === 'createOrAttach' && sessionId === 'fresh'
        ? Promise.reject(new Error('Daemon no longer owns its endpoint; reconnect'))
        : undefined
    )
    await adapter.spawn({ sessionId: 'fresh', cols: 80, rows: 24 })
    // A round trip on the new connection, so the replacement inventory check has settled.
    await adapter.listProcesses()
    expect(reported).toEqual([])
  }
)

it('does not reconnect for an attach whose adapter closed while it waited for a respawn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-live-respawn-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const respawnStarted = Promise.withResolvers<void>()
  const respawnSettled = Promise.withResolvers<void>()
  const adapter = new DaemonPtyAdapter({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: join(dir, 'daemon.token'),
    respawn: () => {
      respawnStarted.resolve()
      return respawnSettled.promise
    }
  })
  const spawned = adapter.spawn({ cols: 80, rows: 24 }).catch((error: unknown) => error)
  await respawnStarted.promise
  const attached = adapter.attach(SESSION_IDS[0])
  adapter.dispose()
  respawnSettled.resolve()
  // A reconnect would fail with the missing socket's connect error instead.
  await expect(attached).rejects.toBeInstanceOf(LocalPtyProviderChangedError)
  await spawned
})
