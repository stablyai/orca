import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
  harness.subprocess.emitData('LATEST SCREEN\r\n')
  expect((await harness.adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.data).toContain(
    'LATEST SCREEN'
  )
})

afterEach(() => {
  vi.doUnmock('../../emulation/headless-emulator-entry')
})

it('saves the surviving PTY screen on Sleep even when reattachment could not load emulation', async () => {
  await harness.adapter.shutdown(id, { keepHistory: true, immediate: true })
  expect(await harness.adapter.probePtyLiveness(id)).toBe(false)
  const reader = new HistoryReader(harness.options.historyPath)
  expect(await reader.detectColdRestore(id)).toMatchObject({
    snapshotAnsi: expect.stringContaining('LATEST SCREEN')
  })
  expect(getLoadedHeadlessEmulator).toThrow()
})

it('keeps the PTY alive when Sleep cannot replay the previous incremental history', async () => {
  const history = harness.adapter.getHistoryManager()!
  await history.openSession(id, { cwd: '', ...grid })
  await history.appendIncrements(id, 1, [{ kind: 'output', data: 'OLDER SCREEN' }])
  history.suspendSession(id)

  await expect(
    harness.adapter.shutdown(id, { keepHistory: true, immediate: true })
  ).rejects.toThrow()
  expect(await harness.adapter.probePtyLiveness(id)).toBe(true)
})
