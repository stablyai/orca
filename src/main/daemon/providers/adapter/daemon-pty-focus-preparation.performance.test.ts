import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonClient } from '../../transport/client/daemon-client'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import {
  createRecordingMockSubprocess,
  type RecordingMockSubprocess
} from '../testing/daemon-pty-adapter-harness.test-fixture'
import { RuntimeTerminalWriter } from '../../../runtime/terminal/input/runtime-terminal-writer'
import { createTerminalWriteGuards } from '../../../runtime/terminal/input/terminal-input-admission'
import { countIo, expectIoAtScale } from '../../../../shared/testing/operation-count.test-support'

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
})
