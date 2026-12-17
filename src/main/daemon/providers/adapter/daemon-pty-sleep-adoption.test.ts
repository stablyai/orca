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
  const previous = new DaemonClient(harness.options)
  try {
    await previous.ensureConnected()
    await previous.request('createOrAttach', { sessionId: id, ...grid })
  } finally {
    previous.disconnect()
  }
  vi.spyOn(emulatorLoader, 'loadHeadlessEmulator').mockRejectedValue(
    new Error('emulation chunk unavailable')
  )
  await expect(harness.adapter.attach(id)).rejects.toThrow()
})

async function emitLatestScreen(): Promise<string> {
  harness.subprocess.emitData('LATEST SCREEN\r\n')
  const data = (await harness.adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.data ?? ''
  expect(data).toContain('LATEST SCREEN')
  return data
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('saves the surviving PTY screen on Sleep even when reattachment could not load emulation', async () => {
  await emitLatestScreen()
  await harness.adapter.shutdown(id, { keepHistory: true, immediate: true })
  expect(await harness.adapter.probePtyLiveness(id)).toBe(false)
  const reader = new HistoryReader(harness.options.historyPath)
  expect(await reader.detectColdRestore(id)).toMatchObject({
    snapshotAnsi: expect.stringContaining('LATEST SCREEN')
  })
  expect(emulatorLoader.getLoadedHeadlessEmulator).toThrow()
})

it('keeps the PTY alive when Sleep cannot replay the previous incremental history', async () => {
  await emitLatestScreen()
  const history = harness.adapter.getHistoryManager()!
  await history.openSession(id, { cwd: '', ...grid })
  await history.appendIncrements(id, 1, [{ kind: 'output', data: 'OLDER SCREEN' }])
  history.suspendSession(id)

  await expect(
    harness.adapter.shutdown(id, { keepHistory: true, immediate: true })
  ).rejects.toThrow()
  expect(await harness.adapter.probePtyLiveness(id)).toBe(true)
})

it('delivers the raw multiplex snapshot when an unattached daemon screen cannot be projected', async () => {
  const rawScreen = await emitLatestScreen()
  const runtime = new SurvivorRuntime()
  const terminal = runtime.recordSurvivor()
  const connectionId = 'remote'
  const events: unknown[] = []
  let screen = ''
  const snapshot = Promise.withResolvers<void>()
  const closed = TERMINAL_MULTIPLEX_METHODS[0].handler(
    {},
    {
      runtime,
      connectionId,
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
      },
      sendBinary(bytes) {
        const frame = decodeTerminalStreamFrame(bytes)
        if (frame?.opcode === TerminalStreamOpcode.SnapshotChunk) {
          screen += decodeTerminalStreamText(frame.payload)
        } else if (frame?.opcode === TerminalStreamOpcode.SnapshotEnd) {
          snapshot.resolve()
        } else if (frame?.opcode === TerminalStreamOpcode.Error) {
          snapshot.reject(new Error(decodeTerminalStreamText(frame.payload)))
        }
      }
    },
    (event) => events.push(event)
  )
  try {
    await snapshot.promise
    expect(events).toContainEqual(expect.objectContaining({ type: 'subscribed', streamId: 1 }))
    expect(screen).toBe(rawScreen)
    expect((await runtime.readTerminal(terminal, { screen: true })).source).toBe(
      'screen-unavailable'
    )
  } finally {
    runtime.cleanupSubscriptionsForConnection(connectionId)
    await closed
  }
})

async function refuseSleepWithDeepHistory(): Promise<void> {
  const { adapter, subprocess, options } = harness
  const client = new DaemonClient(options)
  const emulator = new HeadlessEmulator(grid)
  try {
    await client.ensureConnected()
    const lines = `OLDEST\r\n${'saved\r\n'.repeat(1_499)}`
    subprocess.emitData(lines)
    await emulator.write(lines)
    const snapshot = emulator.getSnapshot()
    await client.request('getSnapshot', { sessionId: id })
    const take = await client.request('takePendingOutput', { sessionId: id, includeSnapshot: true })
    expect(take).toMatchObject({ seq: 1, snapshot: { scrollbackLines: 1_000 } })

    const history = adapter.getHistoryManager()!
    await history.openSession(id, { cwd: '', ...grid })
    await history.checkpoint(id, snapshot, { pendingOutputSeq: 1 })
    history.suspendSession(id)
    await emitLatestScreen()

    await expect(adapter.shutdown(id, { keepHistory: true, immediate: true })).rejects.toThrow()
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

    vi.mocked(emulatorLoader.loadHeadlessEmulator).mockResolvedValue(
      await import('../../emulation/headless-emulator-entry')
    )
    expect((await runtime.readTerminal(terminal, { limit: 2_000 })).tail).toContain('LATEST SCREEN')
    if (retry === 'reattach') {
      const reattached = await adapter.attach(id)
      expect(reattached.snapshot).toContain('OLDEST')
      expect(reattached.snapshot).toContain('LATEST SCREEN')
    } else {
      await adapter.shutdown(id, { keepHistory: true, immediate: true })
    }
    expect(await new HistoryReader(options.historyPath).detectColdRestore(id)).toMatchObject({
      pendingOutputSeq: 2,
      scrollbackLines: 1_478,
      scrollbackAnsi: expect.stringContaining('OLDEST'),
      snapshotAnsi: expect.stringContaining('LATEST SCREEN')
    })
  }
)

it.each(['matching', 'newer', 'repeating', 'checkpoint'])(
  'protects a torn resize log when retrying Sleep with %s live output',
  async (state) => {
    const { adapter, options, subprocess } = harness
    const history = adapter.getHistoryManager()!
    const first =
      state === 'checkpoint'
        ? '\x1b]7;file://host/workspace/repo\x07\x1b[>1uOLDEST\r\n'
        : 'OLDEST\r\n'
    const last = `${'same\r\n'.repeat(1_499)}${state === 'repeating' ? '' : 'COMPLETE\r\n'}`
    const client = new DaemonClient(options)
    const sleep = () => adapter.shutdown(id, { keepHistory: true, immediate: true })
    const take = (includeSnapshot = false) =>
      client.request<TakePendingOutputResult>('takePendingOutput', {
        sessionId: id,
        includeSnapshot
      })
    try {
      await client.ensureConnected()
      subprocess.emitData(first)
      const initial = await take(state === 'checkpoint')
      await history.openSession(id, { cwd: '', ...grid })
      if (state === 'checkpoint') {
        expect(initial.snapshot).toMatchObject({
          cwd: '/workspace/repo',
          modes: { kittyKeyboardFlags: 1 }
        })
        await history.checkpoint(id, initial.snapshot!, { pendingOutputSeq: initial.seq })
      } else {
        await history.appendIncrements(id, initial.seq, initial.records)
      }
      subprocess.emitData(last)
      await client.request('resize', { sessionId: id, ...grid })
      const batch = await take()
      await history.appendIncrements(id, batch.seq, batch.records)
      history.suspendSession(id)
      const path = join(options.historyPath, id, 'output.log')
      const prefix = (await readFile(path)).subarray(0, -1)
      await truncate(path, prefix.length)

      await expect(sleep()).rejects.toThrow()
      expect(await adapter.probePtyLiveness(id)).toBe(true)

      vi.mocked(emulatorLoader.loadHeadlessEmulator).mockResolvedValue(
        await import('../../emulation/headless-emulator-entry')
      )
      if (state === 'newer' || state === 'repeating') {
        const data = `UNSAVED\r\n${state === 'repeating' ? 'same\r\n'.repeat(1_030) : ''}`
        subprocess.emitData(data)
        await expect(sleep()).rejects.toThrow('Cannot checkpoint terminal before Sleep')
        expect(await adapter.probePtyLiveness(id)).toBe(true)
        expect(await take()).toMatchObject({
          seq: 3,
          records: [{ kind: 'output', data }]
        })
        // The queue is now empty, but batch 3 never made it to disk.
        await expect(sleep()).rejects.toThrow('Cannot checkpoint terminal before Sleep')
        expect(await adapter.probePtyLiveness(id)).toBe(true)
      } else {
        await sleep()
        expect(await adapter.probePtyLiveness(id)).toBe(false)
        const wake = await adapter.spawn({ sessionId: id, ...grid })
        expect(wake.coldRestore?.scrollback).toContain('OLDEST')
        expect(wake.coldRestore?.scrollback).toContain('COMPLETE')
        if (state === 'checkpoint') {
          expect(wake.coldRestore?.cwd).toBe('/workspace/repo')
        }
      }
      expect(history.hasWriter(id)).toBe(false)
      const preserved = await readFile(path)
      expect(preserved).toHaveLength(prefix.length)
      expect(preserved.equals(prefix)).toBe(true)
    } finally {
      client.disconnect()
    }
  }
)
