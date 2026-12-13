import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonServer } from '../daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { DaemonFileLog } from '../../observability/daemon-file-log'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { TerminalHost } from '../../terminal-host/terminal-host'
import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

type LoggedDaemonEvent = { event: string; details: Record<string, unknown> }

function createCaptureLog(): { log: DaemonFileLog; events: LoggedDaemonEvent[] } {
  const events: LoggedDaemonEvent[] = []
  return {
    events,
    log: {
      log(event, details = {}) {
        events.push({ event, details })
      },
      close() {}
    }
  }
}

function createControllableSubprocess(opts: { exitSynchronouslyOnSubscribe?: boolean } = {}): {
  handle: SubprocessHandle
  emitExit: (code: number, cause?: TerminalExitCause) => void
} {
  let notifyExit: ((code: number, cause?: TerminalExitCause) => void) | null = null
  const emitExit = (code: number, cause?: TerminalExitCause): void => {
    notifyExit?.(code, cause)
  }
  const handle: SubprocessHandle = {
    pid: 44491,
    getForegroundProcess: () => null,
    write() {},
    resize() {},
    kill: () => emitExit(0, { kind: 'operator_close' }),
    terminateOwnedTree: () => 'unavailable' as const,
    forceKill: () => emitExit(137, { kind: 'signaled', signal: 9 }),
    signal() {},
    onData() {},
    onExit(callback) {
      notifyExit = callback
      if (opts.exitSynchronouslyOnSubscribe) {
        callback(0, { kind: 'exited', exitCode: 0 })
      }
    },
    dispose() {}
  }
  return { handle, emitExit }
}

describe('daemon session exit log attribution (TerminalHost)', () => {
  it('logs session-exited with terminalHandle when a process exits synchronously during start', async () => {
    const capture = createCaptureLog()
    const host = new TerminalHost({
      spawnSubprocess: () =>
        createControllableSubprocess({ exitSynchronouslyOnSubscribe: true }).handle,
      reportReadinessEvent: (event, details) => capture.log.log(event, details)
    })

    await expect(
      host.createOrAttach({
        sessionId: 'pty-early-exit',
        cols: 80,
        rows: 24,
        env: { ORCA_TERMINAL_HANDLE: 'term_early' },
        streamClient: { onData() {}, onExit() {} }
      })
    ).rejects.toThrow()

    const exits = capture.events.filter((entry) => entry.event === 'session-exited')
    expect(exits).toHaveLength(1)
    expect(exits[0].details).toMatchObject({
      sessionId: 'pty-early-exit',
      terminalHandle: 'term_early',
      code: 0,
      cause: 'exited',
      attached: false
    })

    await host.dispose()
  })

  it('logs session-exited with terminalHandle when an unattached session exits', async () => {
    const capture = createCaptureLog()
    const proc = createControllableSubprocess()
    const host = new TerminalHost({
      spawnSubprocess: () => proc.handle,
      reportReadinessEvent: (event, details) => capture.log.log(event, details)
    })

    const created = await host.createOrAttach({
      sessionId: 'pty-detached',
      cols: 80,
      rows: 24,
      env: { ORCA_TERMINAL_HANDLE: 'term_detached' },
      streamClient: { onData() {}, onExit() {} }
    })
    host.detach('pty-detached', created.attachToken)
    proc.emitExit(0, { kind: 'exited', exitCode: 0 })

    const exits = capture.events.filter((entry) => entry.event === 'session-exited')
    expect(exits).toHaveLength(1)
    expect(exits[0].details).toMatchObject({
      sessionId: 'pty-detached',
      terminalHandle: 'term_detached',
      code: 0,
      cause: 'exited',
      attached: false
    })

    await host.dispose()
  })
})

describe.skipIf(process.platform === 'win32')(
  'daemon session exit log attribution (DaemonServer)',
  () => {
    let dir: string
    let server: DaemonServer
    let client: DaemonClient
    let capture: ReturnType<typeof createCaptureLog>
    let spawnedById: Map<string, ReturnType<typeof createControllableSubprocess>>

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), 'daemon-exit-log-'))
      const socketPath = getDaemonSocketPath(dir)
      const tokenPath = join(dir, 'test.token')
      capture = createCaptureLog()
      spawnedById = new Map()
      server = new DaemonServer({
        socketPath,
        tokenPath,
        log: capture.log,
        spawnSubprocess: (opts) => {
          const proc = createControllableSubprocess()
          spawnedById.set(opts.sessionId, proc)
          return proc.handle
        },
        hostTerminalLedgerDir: join(dir, 'terminals')
      })
      await server.start()
      client = new DaemonClient({ socketPath, tokenPath })
      await client.ensureConnected()
    })

    afterEach(async () => {
      client.disconnect()
      await server.shutdown()
      rmSync(dir, { recursive: true, force: true })
    })

    it('includes terminalHandle on session-created, session-exited, and session-killed logs', async () => {
      await client.request('createOrAttach', {
        sessionId: 'pty-natural',
        cols: 80,
        rows: 24,
        env: { ORCA_TERMINAL_HANDLE: 'term_natural' }
      })
      spawnedById.get('pty-natural')?.emitExit(0, { kind: 'exited', exitCode: 0 })

      await expect
        .poll(() => capture.events.find((entry) => entry.event === 'session-exited')?.details)
        .toMatchObject({
          sessionId: 'pty-natural',
          terminalHandle: 'term_natural',
          code: 0,
          cause: 'exited'
        })

      expect(
        capture.events.find(
          (entry) => entry.event === 'session-created' && entry.details.sessionId === 'pty-natural'
        )?.details
      ).toMatchObject({
        sessionId: 'pty-natural',
        terminalHandle: 'term_natural'
      })

      await client.request('createOrAttach', {
        sessionId: 'pty-killed',
        cols: 80,
        rows: 24,
        env: { ORCA_TERMINAL_HANDLE: 'term_killed' }
      })
      await client.request('kill', { sessionId: 'pty-killed', immediate: true })

      expect(
        capture.events.find(
          (entry) => entry.event === 'session-killed' && entry.details.sessionId === 'pty-killed'
        )?.details
      ).toMatchObject({
        sessionId: 'pty-killed',
        terminalHandle: 'term_killed',
        immediate: true
      })
    })
  }
)
