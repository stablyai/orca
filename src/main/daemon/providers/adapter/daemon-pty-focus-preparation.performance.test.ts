import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonClient } from '../../transport/client/daemon-client'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { ensureDaemonSocketDir } from '../../endpoint/publication/daemon-socket-endpoint-path'
import { NOTIFY_PREFIX } from '../../protocol/daemon-rpc-contract'
import {
  createNdjsonParser,
  encodeNdjson
} from '../../../../shared/json-stream/main-process-ndjson-framer'
import {
  createRecordingMockSubprocess,
  type RecordingMockSubprocess
} from '../testing/daemon-pty-adapter-harness.test-fixture'
import { RuntimeTerminalWriter } from '../../../runtime/terminal/input/runtime-terminal-writer'
import { createTerminalWriteGuards } from '../../../runtime/terminal/input/terminal-input-admission'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

async function startDaemonWithSession() {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-focus-prep-'))
  const socketPath = getDaemonSocketPath(dir)
  const tokenPath = join(dir, 'test.token')
  let subprocess!: RecordingMockSubprocess
  const server = new DaemonServer({
    socketPath,
    tokenPath,
    spawnSubprocess: () => {
      subprocess = createRecordingMockSubprocess({
        onWrite: (data, emitData) => {
          if (data === '\x1b[I') {
            queueMicrotask(() => emitData('focus-redrawn'))
          }
        }
      })
      return subprocess
    },
    hostTerminalLedgerDir: join(dir, 'terminals')
  })
  await server.start()
  const adapter = new DaemonPtyAdapter({ socketPath, tokenPath })
  await adapter.spawn({ sessionId: 'pty-1', cols: 80, rows: 24 })
  const driver = { kind: 'mobile' as const, clientId: 'phone-1' }
  const runtime = { getDriver: () => driver }
  const writer = new RuntimeTerminalWriter(
    (id, data) => adapter.write(id, data),
    () => process.platform,
    () => null,
    (id, data) => adapter.writeWithSettlement(id, data)
  )
  const sendMobileBatch = (text: string) =>
    writer.writeAction(
      'pty-1',
      { text, enter: false, interrupt: false },
      text,
      createTerminalWriteGuards(
        runtime,
        {
          inputKind: 'driving',
          inputSource: 'mobile',
          requireWriteSettlement: true
        },
        (id) => adapter.prepareInput(id) ?? undefined,
        () => 1,
        text
      )
    )
  return {
    adapter,
    server,
    subprocess,
    sendMobileBatch,
    cleanup: async () => {
      await adapter.disconnectOnly()
      await server.shutdown()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

let activeIo: ReturnType<typeof countIo> | undefined
afterEach(() => {
  activeIo?.restore()
  activeIo = undefined
  vi.restoreAllMocks()
})

// Guards STA-32035 (regression from #76139): every phone terminal input batch sent a serialized
// `claimFocus` request/reply RPC to the daemon even when the session had never lost focus or had
// already recovered it on an earlier batch.
describe('mobile terminal input daemon focus preparation budget', () => {
  it('sends zero daemon request/reply RPCs across mobile input batches on a focused session', async () => {
    const io = countIo()
    activeIo = io
    io.spy('rpc', DaemonClient.prototype, 'request')

    await expectIoAtScale(
      () => startDaemonWithSession(),
      async ({ sendMobileBatch, subprocess }, count) => {
        for (let i = 0; i < count; i += 1) {
          const settlement = await sendMobileBatch(`k${i}`)
          expect(settlement?.outcome).toBe('accepted')
        }
        await vi.waitFor(() => {
          expect(subprocess.writes).toHaveLength(count)
        })
      },
      {
        n: 5,
        ceiling: { fs: 0, rpc: 0, sql: 0 },
        io,
        cleanup: ({ cleanup }) => cleanup()
      }
    )
  })

  it('sends one focus-recovery RPC after a ?1004 blur and zero on subsequent mobile batches', async () => {
    const io = countIo()
    activeIo = io
    io.spy('rpc', DaemonClient.prototype, 'request')

    await expectIoAtScale(
      async () => {
        const harness = await startDaemonWithSession()
        harness.subprocess.emitData('\x1b[?1004h')
        harness.adapter.write('pty-1', '\x1b[O')
        await vi.waitFor(() => {
          expect(harness.subprocess.writes).toEqual(['\x1b[O'])
        })
        return harness
      },
      async ({ sendMobileBatch, subprocess }, count) => {
        for (let i = 0; i < count; i += 1) {
          const settlement = await sendMobileBatch(`m${i}`)
          expect(settlement?.outcome).toBe('accepted')
        }
        await vi.waitFor(() => {
          expect(subprocess.writes).toHaveLength(count + 2)
        })
        // Focus-in must precede the first mobile input batch in exact order.
        expect(subprocess.writes.slice(0, 3)).toEqual(['\x1b[O', '\x1b[I', 'm0'])
      },
      {
        n: 5,
        ceiling: { fs: 0, rpc: 1, sql: 0 },
        io,
        cleanup: ({ cleanup }) => cleanup()
      }
    )
  })

  it('sends zero claimFocus RPCs against a legacy daemon whose hello omits inputFocusClaim', async () => {
    const io = countIo()
    activeIo = io
    io.spy('rpc', DaemonClient.prototype, 'request')

    await expectIoAtScale(
      async () => {
        const dir = mkdtempSync(join(tmpdir(), 'daemon-focus-legacy-'))
        const socketPath = getDaemonSocketPath(dir)
        const tokenPath = join(dir, 'test.token')
        writeFileSync(tokenPath, 'legacy-token')
        if (process.platform !== 'win32') {
          ensureDaemonSocketDir(socketPath)
          rmSync(socketPath, { force: true })
        }
        const sockets = new Set<Socket>()
        const writes: string[] = []
        const server = createServer((socket) => {
          sockets.add(socket)
          socket.on('close', () => sockets.delete(socket))
          let greeted = false
          const parser = createNdjsonParser((raw) => {
            if (!isRecord(raw)) {
              return
            }
            if (!greeted) {
              greeted = true
              socket.write(
                encodeNdjson({
                  type: 'hello',
                  ok: true,
                  daemonIdentity: {
                    pid: 999_999,
                    startedAtMs: 1_700_000_000_000,
                    launchNonce: 'old'
                  }
                })
              )
              return
            }
            const id = typeof raw.id === 'string' ? raw.id : ''
            if (
              raw.type === 'write' &&
              isRecord(raw.payload) &&
              typeof raw.payload.data === 'string'
            ) {
              writes.push(raw.payload.data)
            }
            if (!id.startsWith(NOTIFY_PREFIX)) {
              const payload =
                raw.type === 'createOrAttach'
                  ? { isNew: false, snapshot: null, pid: 4242, shellState: 'ready' }
                  : {}
              socket.write(encodeNdjson({ id, ok: true, payload }))
            }
          })
          socket.on('data', (chunk) => parser.feed(chunk.toString('utf8')))
        })
        await new Promise<void>((resolve) => server.listen(socketPath, resolve))
        const adapter = new DaemonPtyAdapter({ socketPath, tokenPath })
        await adapter.spawn({ sessionId: 'pty-1', cols: 80, rows: 24 })
        const driver = { kind: 'mobile' as const, clientId: 'phone-1' }
        const writer = new RuntimeTerminalWriter(
          (id, data) => adapter.write(id, data),
          () => process.platform,
          () => null,
          (id, data) => adapter.writeWithSettlement(id, data)
        )
        const sendMobileBatch = (text: string) =>
          writer.writeAction(
            'pty-1',
            { text, enter: false, interrupt: false },
            text,
            createTerminalWriteGuards(
              { getDriver: () => driver },
              { inputKind: 'driving', inputSource: 'mobile', requireWriteSettlement: true },
              (id) => adapter.prepareInput(id) ?? undefined,
              () => 1,
              text
            )
          )
        return {
          writes,
          sendMobileBatch,
          cleanup: async () => {
            await adapter.disconnectOnly()
            for (const socket of sockets) {
              socket.destroy()
            }
            await new Promise<void>((resolve) => server.close(() => resolve()))
            rmSync(dir, { recursive: true, force: true })
          }
        }
      },
      async ({ sendMobileBatch, writes }, count) => {
        for (let i = 0; i < count; i += 1) {
          const settlement = await sendMobileBatch(`legacy${i}`)
          expect(settlement?.outcome).toBe('accepted')
        }
        await vi.waitFor(() => {
          expect(writes).toHaveLength(count)
        })
        expect(writes).not.toContain('')
      },
      {
        n: 5,
        ceiling: { fs: 0, rpc: 0, sql: 0 },
        io,
        cleanup: ({ cleanup }) => cleanup()
      }
    )
  })
})
