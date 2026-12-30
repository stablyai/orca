import '../../pty-subprocess/testing/mock-descendant-sweep'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { HeadlessEmulator } from '../../emulation/headless-emulator'
import * as emulatorLoader from '../../emulation/headless-emulator-loader'
import { HistoryReader } from '../../history/restoration/history-reader'
import { getHistorySessionDirName } from '../../history/storage/history-paths'
import { encodeLogBatch } from '../../history/storage/terminal-history-log'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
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
    this.parts.ptyHost.setPtyController({
      write: () => false,
      kill: () => false,
      getForegroundProcess: async () => null,
      getSize: () => grid,
      serializeProviderBuffer: (ptyId, opts) => harness.adapter.getBufferSnapshot(ptyId, opts)
    })
    return this.parts.records.issuePtyHandle(
      this.parts.registry.recordPtyWorktree(id, 'folder:example', { connected: true })
    )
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

/** Saves far more rows than the surviving daemon keeps, as an earlier app did. */
async function saveDeepHistory(): Promise<TerminalSnapshot> {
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
    expect(take).toMatchObject({ seq: 1, snapshot: { scrollbackLines: 100 } })

    const history = adapter.getHistoryManager()!
    await history.openSession(id, { cwd: '', ...grid })
    await history.checkpoint(id, snapshot, { pendingOutputSeq: 1 })
    history.suspendSession(id)
    return snapshot
  } finally {
    emulator.dispose()
    client.disconnect()
  }
}

async function refuseSleepWithDeepHistory(): Promise<void> {
  const { adapter, options } = harness
  await refuseAttach()
  const snapshot = await saveDeepHistory()
  await emitLatestScreen()

  await expect(sleep()).rejects.toThrow(unavailable)
  expect(await adapter.probePtyLiveness(id)).toBe(true)
  expect(await new HistoryReader(options.historyPath).detectColdRestore(id)).toMatchObject({
    pendingOutputSeq: 1,
    scrollbackLines: 1_477,
    snapshotAnsi: snapshot.snapshotAnsi
  })
  expect(adapter.getHistoryManager()!.hasWriter(id)).toBe(false)
}

it.each(['reattach', 'Sleep'])(
  '%s preserves deep history after a terminal read without a history writer',
  async (retry) => {
    await refuseSleepWithDeepHistory()
    const { adapter, options } = harness
    const runtime = new SurvivorRuntime()
    const terminal = runtime.recordSurvivor()
    await runtime.parts.queries.readTerminal(terminal, { limit: 2_000 })

    vi.mocked(emulatorLoader.loadHeadlessEmulator).mockRestore()
    expect((await runtime.parts.queries.readTerminal(terminal, { limit: 2_000 })).tail).toContain(
      'LATEST SCREEN'
    )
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

it.each([
  { when: 'opened again', isOpened: true },
  { when: 'put to sleep unopened', isOpened: false }
])(
  'keeps old and new output of a shell $when after the app died in the middle of a save',
  async ({ isOpened }) => {
    const { adapter, options, subprocess } = harness
    await saveDeepHistory()
    const log = join(options.historyPath, getHistorySessionDirName(id), 'output.log')
    appendFileSync(log, encodeLogBatch(2, [{ kind: 'output', data: 'TORN' }]).subarray(0, -2))

    if (isOpened) {
      await adapter.spawn({ sessionId: id, ...grid })
    }
    subprocess.emitData('LATEST SCREEN\r\n')
    await sleep()

    const restored = await new HistoryReader(options.historyPath).detectColdRestore(id)
    expect(restored?.snapshotAnsi).toMatch(/OLDEST[^]*LATEST SCREEN/)
  }
)
