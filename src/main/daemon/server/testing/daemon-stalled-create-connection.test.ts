import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { DaemonRequest } from '../../protocol/daemon-rpc-contract'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { DaemonServer } from '../daemon-server'

const LIVE_ID = 'live'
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

it.each([
  { daemon: 'answers the cancel late', answersCancel: true, expectedRespawns: 0 },
  { daemon: 'only sends terminal output', answersCancel: false, expectedRespawns: 1 }
])(
  'respawns $expectedRespawns times for an unanswered create when the daemon $daemon',
  async ({ answersCancel, expectedRespawns }) => {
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
    const adapter = new DaemonPtyAdapter({
      socketPath,
      tokenPath,
      respawn: async () => {
        respawns++
        stalls = false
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
      request.payload.sessionId === STALLED_ID
        ? new Promise((resolve) => {
            if (request.type === 'cancelCreateOrAttach') {
              answerCancel = () => resolve({ canceled: false })
            }
          })
        : route(clientId, request)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    let failure: unknown = null
    const stalled = adapter
      .spawn({ sessionId: STALLED_ID, cols: 80, rows: 24 })
      .catch((error: unknown) => {
        failure = error
      })
    // Create timeout (30 s), cancel timeout (5 s) and late-reply grace (5 s).
    for (let elapsedMs = 0; !failure && !respawns && elapsedMs < 60_000; elapsedMs += 250) {
      outputs[0]('still-streaming')
      // Past the cancel's own 5 s timeout, inside the grace that follows it.
      if (answersCancel && elapsedMs > 37_000) {
        answerCancel()
      }
      await vi.advanceTimersByTimeAsync(250)
      await new Promise((resolve) => setImmediate(resolve))
    }
    vi.useRealTimers()
    stalls = false
    await stalled

    expect(respawns).toBe(expectedRespawns)
    if (answersCancel) {
      expect(failure).toMatchObject({ message: 'Request createOrAttach timed out after 30000ms' })
      const receivedBefore = received
      outputs[0]('after-the-failure')
      await expect.poll(() => received).toBeGreaterThan(receivedBefore)
    }
  }
)
