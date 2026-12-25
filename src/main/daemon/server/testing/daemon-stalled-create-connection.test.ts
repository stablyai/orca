import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { DaemonRequest } from '../../protocol/daemon-rpc-contract'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { PtyWriteUnavailableError } from '../../../providers/pty/write-unavailable-error'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonServer } from '../daemon-server'

const LIVE_ID = 'live'
const STALLED_ID = 'stalled-create'
const LATER_ID = 'later-stalled-create'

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

it.each([
  {
    daemon: 'answers only the cancel, late',
    answersCancel: true,
    answersCreate: false,
    expectedRespawns: 0
  },
  {
    daemon: 'answers the cancel late and then the create',
    answersCancel: true,
    answersCreate: true,
    expectedRespawns: 0
  },
  {
    daemon: 'only sends terminal output',
    answersCancel: false,
    answersCreate: false,
    expectedRespawns: 1
  },
  {
    daemon: 'only sends terminal output and input arrives while it is checked',
    answersCancel: false,
    answersCreate: false,
    typesDuringCheck: true,
    expectedRespawns: 1
  }
])(
  'keeps the live terminal streaming and respawns $expectedRespawns times for an unanswered create when the daemon $daemon',
  async ({ answersCancel, answersCreate, typesDuringCheck, expectedRespawns }) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-stalled-create-'))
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
    let stalls = true
    let answerCancel = (): void => {}
    let answerCreate = (): void => {}
    const adapter = new DaemonPtyAdapter({
      socketPath,
      tokenPath,
      respawn: async () => {
        respawns++
        stalls = false
        if (typesDuringCheck) {
          expect(() => adapter.write(LIVE_ID, 'x')).toThrow(PtyWriteUnavailableError)
        }
        await new Promise((resolve) => setImmediate(resolve))
      }
    })
    cleanups.push(() => adapter.dispose())
    let received = 0
    adapter.onData(() => received++)
    await adapter.spawn({ sessionId: LIVE_ID, cols: 80, rows: 24 })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test overrides DaemonServer's private request router.
    const { requestRouter } = server as unknown as {
      requestRouter: { route: (clientId: string, request: DaemonRequest) => Promise<unknown> }
    }
    const route = requestRouter.route.bind(requestRouter)
    requestRouter.route = (clientId, request) =>
      stalls &&
      'payload' in request &&
      request.payload &&
      'sessionId' in request.payload &&
      (request.payload.sessionId === STALLED_ID || request.payload.sessionId === LATER_ID)
        ? new Promise((resolve) => {
            if (request.type === 'cancelCreateOrAttach') {
              answerCancel = () => resolve({ canceled: true })
            } else {
              answerCreate = () => {
                answerCreate = () => {}
                resolve(route(clientId, request))
              }
            }
          })
        : route(clientId, request)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let failure: unknown = null
    let succeeded = false
    const stalled = adapter.spawn({ sessionId: STALLED_ID, cols: 80, rows: 24 }).then(
      () => void (succeeded = true),
      (error: unknown) => void (failure = error)
    )
    let later: Promise<unknown> | null = null
    // Create timeout (30 s), then cancel timeout (10 s).
    for (
      let elapsedMs = 0;
      !failure && !succeeded && !respawns && elapsedMs < 60_000;
      elapsedMs += 250
    ) {
      outputs[0]('still-streaming')
      if (!answersCancel && elapsedMs === 10_000) {
        later = adapter.spawn({ sessionId: LATER_ID, cols: 80, rows: 24 })
      }
      if (answersCancel && elapsedMs > 37_000) {
        answerCancel()
      }
      if (answersCreate && elapsedMs > 38_000) {
        answerCreate()
      }
      await vi.advanceTimersByTimeAsync(250)
      await new Promise((resolve) => setImmediate(resolve))
    }
    vi.useRealTimers()
    stalls = false
    await stalled

    expect(respawns).toBe(expectedRespawns)
    expect(succeeded).toBe(answersCreate || !answersCancel)
    if (answersCancel && !answersCreate) {
      expect(failure).toMatchObject({ message: 'Request createOrAttach timed out after 30000ms' })
    }
    // A create still waiting when the daemon was checked is retried too.
    await later
    if (typesDuringCheck) {
      // That input closed the connection, as on a dead daemon; the first output after it must still arrive.
      await adapter.attach(LIVE_ID)
    }
    received = 0
    outputs[0]('after-the-stall')
    await expect.poll(() => received).toBe(1)
  }
)
