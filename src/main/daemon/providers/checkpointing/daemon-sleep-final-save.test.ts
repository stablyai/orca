import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, expect, it, vi } from 'vitest'
import { HistoryReader } from '../../history/restoration/history-reader'
import { DaemonRequestTimeoutError } from '../../protocol/daemon-errors'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-sleep-final-save-')

afterEach(() => vi.restoreAllMocks())

it('keeps the terminal and its newest output when the reply to the last save is lost', async () => {
  const { adapter, options } = harness
  const { id } = await adapter.spawn({ cols: 80, rows: 24, sessionId: 'lost-reply', cwd: '/tmp' })
  const { client, checkpoints } = adapter['parts']
  harness.subprocess.emitData('SAVED\r\n')
  expect(await checkpoints.writeSessionCheckpoint(id, { final: false, teardown: false })).toBe(
    'done'
  )
  harness.subprocess.emitData('NEWEST\r\n')

  const request = client.request.bind(client)
  const spy = vi.spyOn(client, 'request').mockImplementation(async (type, payload, timeoutMs) => {
    const reply = await request(type, payload, timeoutMs)
    if (type === 'takePendingOutput') {
      throw new DaemonRequestTimeoutError('reply lost after the daemon drained its output')
    }
    return reply
  })
  const sleep = () => adapter.shutdown(id, { immediate: true, keepHistory: true })
  await expect(sleep()).rejects.toThrow('terminal_history_not_written')
  expect(await adapter.probePtyLiveness(id)).toBe(true)

  spy.mockRestore()
  await sleep()
  expect(await adapter.probePtyLiveness(id)).toBe(false)
  const saved = await new HistoryReader(options.historyPath).detectColdRestore(id)
  expect(saved?.snapshotAnsi).toMatch(/SAVED[^]*NEWEST/)
})
