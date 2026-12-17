import '../../pty-subprocess/testing/mock-descendant-sweep'
import { readFile, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  encodeTerminalStreamJson,
  TerminalStreamOpcode
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { TERMINAL_MULTIPLEX_METHODS } from '../../../runtime/rpc/methods/terminal/terminal-multiplex-method'
import { TERMINAL_SUBSCRIBE_METHODS } from '../../../runtime/rpc/methods/terminal/terminal-subscribe-method'
import { HeadlessEmulator } from '../../emulation/headless-emulator'
import * as emulatorLoader from '../../emulation/headless-emulator-loader'
import { HistoryReader } from '../../history/restoration/history-reader'
import type { TakePendingOutputResult } from '../../protocol/daemon-rpc-contract'
import { DaemonClient } from '../../transport/client/daemon-client'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

vi.hoisted(() => {
  vi.resetModules()
})

const harness = registerDaemonPtyAdapterHarness('orca-sleep-')
const id = 'survivor'
const grid = { cols: 80, rows: 24 }

class SurvivorRuntime extends OrcaRuntimeService {
  recordSurvivor(): string {
    this.setPtyController({
      write: () => false,
      kill: () => false,
      getForegroundProcess: async () => null,
      getSize: () => grid,
      serializeProviderBuffer: (ptyId, opts) => harness.adapter.getBufferSnapshot(ptyId, opts)
    })
    return this.issuePtyHandle(this.recordPtyWorktree(id, 'folder:example', { connected: true }))
  }
}

beforeEach(async () => {
  // A surviving daemon may have a different live scrollback limit from the new desktop.
  vi.stubEnv('ORCA_DAEMON_SESSION_SCROLLBACK_ROWS', '100')
  const previous = new DaemonClient(harness.options)
  try {
    await previous.ensureConnected()
    await previous.request('createOrAttach', { sessionId: id, ...grid })
  } finally {
    previous.disconnect()
  }
  vi.stubEnv('ORCA_DAEMON_SESSION_SCROLLBACK_ROWS', '1000')
})

const unavailable = 'emulation chunk unavailable'

async function refuseAttach(): Promise<void> {
  vi.spyOn(emulatorLoader, 'loadHeadlessEmulator').mockRejectedValue(new Error(unavailable))
  await expect(harness.adapter.attach(id)).rejects.toThrow(unavailable)
}

function sleep(): Promise<void> {
  return harness.adapter.shutdown(id, { keepHistory: true, immediate: true })
}

async function emitLatestScreen(): Promise<string> {
  harness.subprocess.emitData('LATEST SCREEN\r\n')
  const data = (await harness.adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.data ?? ''
  expect(data).toContain('LATEST SCREEN')
  return data
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('leaves the survivor and its uncheckpointed bytes untouched when Sleep cannot load emulation', async () => {
  const { adapter, options, subprocess } = harness
  await refuseAttach()
  const data = `UNSAVED\r\n${'same\r\n'.repeat(1_030)}`
  subprocess.emitData(data)
  await expect(sleep()).rejects.toThrow(unavailable)
  expect(await adapter.probePtyLiveness(id)).toBe(true)
  expect(adapter.getHistoryManager()!.hasWriter(id)).toBe(false)
  expect(await new HistoryReader(options.historyPath).detectColdRestoreState(id)).toEqual({
    status: 'none'
  })

  const client = new DaemonClient(options)
  try {
    await client.ensureConnected()
    expect(await client.request('takePendingOutput', { sessionId: id })).toMatchObject({
      seq: 1,
      records: [{ kind: 'output', data }]
    })
  } finally {
    client.disconnect()
  }
})

it.each(['subscribe', 'multiplex'])(
  'delivers the raw survivor screen through terminal.%s after a refused Sleep',
  async (method) => {
    await refuseAttach()
    await expect(sleep()).rejects.toThrow(unavailable)
    const rawScreen = await emitLatestScreen()
    const runtime = new SurvivorRuntime()
    const terminal = runtime.recordSurvivor()
    const connectionId = 'remote'
    const events: unknown[] = []
    let screen = ''
    const snapshot = Promise.withResolvers<void>()
    function sendBinary(bytes: Uint8Array): void {
      const frame = decodeTerminalStreamFrame(bytes)
      if (frame?.opcode === TerminalStreamOpcode.SnapshotChunk) {
        screen += decodeTerminalStreamText(frame.payload)
      } else if (frame?.opcode === TerminalStreamOpcode.SnapshotEnd) {
        snapshot.resolve()
      } else if (frame?.opcode === TerminalStreamOpcode.Error) {
        snapshot.reject(new Error(decodeTerminalStreamText(frame.payload)))
      }
    }
    const context = { runtime, connectionId, sendBinary }
    const emit = (event: unknown): void => {
      events.push(event)
    }
    const closed =
      method === 'subscribe'
        ? TERMINAL_SUBSCRIBE_METHODS[0].handler(
            {
              terminal,
              client: { id: 'phone', type: 'mobile' },
              viewport: grid,
              capabilities: { terminalBinaryStream: 1 }
            },
            context,
            emit
          )
        : TERMINAL_MULTIPLEX_METHODS[0].handler(
            {},
            {
              ...context,
              registerBinaryStreamHandler(streamId, receive) {
                if (streamId === 0) {
                  queueMicrotask(() =>
                    receive({
                      streamId,
                      seq: 0,
                      opcode: TerminalStreamOpcode.Subscribe,
                      payload: encodeTerminalStreamJson({ streamId: 1, terminal })
                    })
                  )
                }
                return () => {}
              }
            },
            emit
          )
    try {
      await Promise.race([snapshot.promise, closed])
      expect(events).toContainEqual(expect.objectContaining({ type: 'subscribed' }))
      expect(screen).toBe(rawScreen)
      expect((await runtime.readTerminal(terminal, { screen: true })).source).toBe(
        'screen-unavailable'
      )
    } finally {
      runtime.cleanupSubscriptionsForConnection(connectionId)
      await closed
    }
  }
)

async function refuseSleepWithDeepHistory(): Promise<void> {
  const { adapter, subprocess, options } = harness
  const client = new DaemonClient(options)
  await refuseAttach()
  const emulator = new HeadlessEmulator(grid)
  try {
    await client.ensureConnected()
    const lines = `OLDEST\r\n${'saved\r\n'.repeat(1_499)}`
    subprocess.emitData(lines)
    await emulator.write(lines)
    const snapshot = emulator.getSnapshot()
    await client.request('getSnapshot', { sessionId: id })
    const take = await client.request('takePendingOutput', { sessionId: id, includeSnapshot: true })
    expect(take).toMatchObject({ seq: 1, snapshot: { scrollbackLines: 100 } })

    const history = adapter.getHistoryManager()!
    await history.openSession(id, { cwd: '', ...grid })
    await history.checkpoint(id, snapshot, { pendingOutputSeq: 1 })
    history.suspendSession(id)
    await emitLatestScreen()

    await expect(sleep()).rejects.toThrow(unavailable)
    expect(await adapter.probePtyLiveness(id)).toBe(true)
    expect(await new HistoryReader(options.historyPath).detectColdRestore(id)).toMatchObject({
      pendingOutputSeq: 1,
      scrollbackLines: 1_477,
      snapshotAnsi: snapshot.snapshotAnsi
    })
    expect(history.hasWriter(id)).toBe(false)
  } finally {
    emulator.dispose()
    client.disconnect()
  }
}

it.each(['reattach', 'Sleep'])(
  '%s preserves deep history after a terminal read without a history writer',
  async (retry) => {
    await refuseSleepWithDeepHistory()
    const { adapter, options } = harness
    const runtime = new SurvivorRuntime()
    const terminal = runtime.recordSurvivor()
    await runtime.readTerminal(terminal, { limit: 2_000 })

    vi.mocked(emulatorLoader.loadHeadlessEmulator).mockRestore()
    expect((await runtime.readTerminal(terminal, { limit: 2_000 })).tail).toContain('LATEST SCREEN')
    if (retry === 'reattach') {
      const reattached = await adapter.attach(id)
      expect(reattached.snapshot).toContain('OLDEST')
      expect(reattached.snapshot).toContain('LATEST SCREEN')
    } else {
      await sleep()
      expect(await adapter.probePtyLiveness(id)).toBe(false)
    }
    expect(await new HistoryReader(options.historyPath).detectColdRestore(id)).toMatchObject({
      pendingOutputSeq: 2,
      scrollbackLines: 1_478,
      scrollbackAnsi: expect.stringContaining('OLDEST'),
      snapshotAnsi: expect.stringContaining('LATEST SCREEN')
    })
  }
)

it('wakes from a truncated resize log when the daemon has a smaller scrollback limit', async () => {
  const { adapter, options, subprocess } = harness
  const history = adapter.getHistoryManager()!
  const client = new DaemonClient(options)
  try {
    await client.ensureConnected()
    subprocess.emitData('\x1b]7;file://host/workspace/repo\x07OLDEST\r\n')
    const initial = await client.request<TakePendingOutputResult>('takePendingOutput', {
      sessionId: id,
      includeSnapshot: true
    })
    await history.openSession(id, { cwd: '', ...grid })
    await history.checkpoint(id, initial.snapshot!, { pendingOutputSeq: initial.seq })
    subprocess.emitData(`\x1b[>1u${'same\r\n'.repeat(1_499)}COMPLETE\r\n`)
    await client.request('resize', { sessionId: id, cols: 82, rows: 24 })
    const batch = await client.request<TakePendingOutputResult>('takePendingOutput', {
      sessionId: id
    })
    expect(batch.records.at(-1)?.kind).toBe('resize')
    await history.appendIncrements(id, batch.seq, batch.records)
    history.suspendSession(id)
    const path = join(options.historyPath, id, 'output.log')
    const prefix = (await readFile(path)).subarray(0, -1)
    await truncate(path, prefix.length)

    await sleep()
    expect(await adapter.probePtyLiveness(id)).toBe(false)
    expect(await new HistoryReader(options.historyPath).detectColdRestoreState(id)).toMatchObject({
      status: 'restored',
      hasUnreadableRecovery: true,
      restoreInfo: {
        cols: 80,
        cwd: '/workspace/repo',
        modes: { kittyKeyboardFlags: 1 },
        scrollbackLines: 1_478
      }
    })
    const wake = await adapter.spawn({ sessionId: id, ...grid })
    expect(wake.coldRestore?.scrollback).toContain('OLDEST')
    expect(wake.coldRestore?.scrollback).toContain('COMPLETE')
    expect(wake.coldRestore?.cwd).toBe('/workspace/repo')
    const preserved = await readFile(path)
    expect(preserved).toHaveLength(prefix.length)
    expect(preserved.equals(prefix)).toBe(true)
  } finally {
    client.disconnect()
  }
})
