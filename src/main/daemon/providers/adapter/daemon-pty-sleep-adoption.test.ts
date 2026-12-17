import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../emulation/headless-emulator'
import { getLoadedHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { HistoryReader } from '../../history/restoration/history-reader'
import { DaemonClient } from '../../transport/client/daemon-client'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

vi.hoisted(() => {
  vi.resetModules()
})

const harness = registerDaemonPtyAdapterHarness('orca-sleep-')
const id = 'survivor'
const grid = { cols: 80, rows: 24 }

beforeEach(async () => {
  const previous = new DaemonClient(harness.options)
  try {
    await previous.ensureConnected()
    await previous.request('createOrAttach', { sessionId: id, ...grid })
  } finally {
    previous.disconnect()
  }
  vi.doMock('../../emulation/headless-emulator-entry', () => {
    throw new Error('emulation chunk unavailable')
  })
  await expect(harness.adapter.attach(id)).rejects.toThrow()
})

async function emitLatestScreen(): Promise<void> {
  harness.subprocess.emitData('LATEST SCREEN\r\n')
  expect((await harness.adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.data).toContain(
    'LATEST SCREEN'
  )
}

afterEach(() => {
  vi.doUnmock('../../emulation/headless-emulator-entry')
})

it('saves the surviving PTY screen on Sleep even when reattachment could not load emulation', async () => {
  await emitLatestScreen()
  await harness.adapter.shutdown(id, { keepHistory: true, immediate: true })
  expect(await harness.adapter.probePtyLiveness(id)).toBe(false)
  const reader = new HistoryReader(harness.options.historyPath)
  expect(await reader.detectColdRestore(id)).toMatchObject({
    snapshotAnsi: expect.stringContaining('LATEST SCREEN')
  })
  expect(getLoadedHeadlessEmulator).toThrow()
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

it('leaves deep checkpoint history and new daemon output intact when Sleep cannot merge them', async () => {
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
    expect(await client.request('takePendingOutput', { sessionId: id })).toMatchObject({
      seq: 2,
      records: [{ kind: 'output', data: 'LATEST SCREEN\r\n' }]
    })
  } finally {
    emulator.dispose()
    client.disconnect()
  }
})
