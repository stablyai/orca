import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DaemonPtyAdapter } from './daemon-pty-adapter'
import { DaemonServer } from '../../server/daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { providerSnapshotLead } from '../../../runtime/terminal/output/provider-sequence-reconciliation'
import type { DaemonFileLog } from '../../observability/daemon-file-log'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'

function createMockSubprocess(): SubprocessHandle & { emitData: (data: string) => void } {
  let onData: ((data: string) => void) | undefined
  let onExit: ((code: number) => void) | undefined
  return {
    pid: 4242,
    getForegroundProcess: vi.fn(() => null),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(() => setTimeout(() => onExit?.(0), 1)),
    terminateOwnedTree: () => 'unavailable' as const,
    forceKill: vi.fn(() => onExit?.(137)),
    signal: vi.fn(),
    onData(callback) {
      onData = callback
    },
    onExit(callback) {
      onExit = callback
    },
    dispose: vi.fn(),
    emitData(data) {
      onData?.(data)
    }
  }
}

let dir: string
let server: DaemonServer
let adapter: DaemonPtyAdapter
let lastSubprocess: ReturnType<typeof createMockSubprocess>

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-reattach-overlay-cut-'))
  const log: DaemonFileLog = { log: () => {}, close: () => {} }
  server = new DaemonServer({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: join(dir, 'test.token'),
    log,
    spawnSubprocess: () => {
      lastSubprocess = createMockSubprocess()
      return lastSubprocess
    }
  })
  await server.start()
  adapter = new DaemonPtyAdapter({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: join(dir, 'test.token'),
    historyPath: join(dir, 'history')
  })
})

afterEach(async () => {
  adapter?.dispose()
  await server?.shutdown()
  rmSync(dir, { recursive: true, force: true })
})

it('cuts the live stream where the painted reattach snapshot ends, so no byte shows twice', async () => {
  const before = 'BEFORE_ATTACH\r\n'
  const during = 'LINE_DURING_OVERLAY\r\n'
  const { id } = await adapter.spawn({ cols: 80, rows: 24, sessionId: 'overlay-cut', cwd: '/tmp' })
  lastSubprocess.emitData(before)
  await vi.waitFor(async () => {
    expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.seq).toBe(before.length)
  })

  let streamed = ''
  const unsubscribe = adapter.onData(({ id: outputId, data }) => {
    if (outputId === id) {
      streamed += data
    }
  })
  // Output lands while the reattach re-snapshots for durable history, after the stream attached.
  const client: { request: (method: string, params?: unknown) => Promise<unknown> } = Reflect.get(
    adapter,
    'client'
  )
  const request = client.request.bind(client)
  let injected = false
  vi.spyOn(client, 'request').mockImplementation(async (method, params) => {
    if (
      !injected &&
      method === 'takePendingOutput' &&
      typeof params === 'object' &&
      params !== null &&
      Reflect.get(params, 'includeSnapshot') === true
    ) {
      injected = true
      lastSubprocess.emitData(during)
    }
    return request(method, params)
  })

  const reattach = await adapter.spawn({ cols: 80, rows: 24, sessionId: id, cwd: '/tmp' })
  await vi.waitFor(() => expect(streamed).toContain(during))
  unsubscribe()

  expect(injected).toBe(true)
  // The line is both painted and streamed live; the cut must cover it so the view drops the live copy.
  expect(reattach.snapshot).toContain('LINE_DURING_OVERLAY')
  const sequence = reattach.providerSequence!
  expect(sequence.value).toBe(before.length)
  expect(sequence.value + providerSnapshotLead(sequence)).toBe(before.length + during.length)
})
