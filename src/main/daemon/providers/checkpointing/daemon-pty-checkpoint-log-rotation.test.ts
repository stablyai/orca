import '../../pty-subprocess/testing/mock-descendant-sweep'
import { expect, it, vi } from 'vitest'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-checkpoint-rotation-')

const SEEDED_ROWS = Array.from(
  { length: 4000 },
  (_, index) => `row-${String(index).padStart(4, '0')}`
)
// Repaints one line, so 1 MiB fills the log without scrolling any seeded row away.
const REPAINT = `\r\x1b[2K${'\x1b[31mspin\x1b[0m\r'.repeat(75_000)}`

it.each([
  ['when a busy session fills its log', false],
  ['when the first rebuild of its log fails', true]
])('keeps scrollback deeper than the live window %s', async (_name, failFirstRebuild) => {
  const { adapter } = harness
  const { id } = await adapter.spawn({ cols: 80, rows: 24, sessionId: 'busy', cwd: '/tmp' })
  const write: (
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ) => Promise<'done' | 'deferred'> = Reflect.get(adapter, 'writeSessionCheckpoint').bind(adapter)
  const lastFullCheckpointAt: Map<string, number> = Reflect.get(adapter, 'lastFullCheckpointAt')
  const emitAndCheckpoint = async (data: string, marker: string): Promise<void> => {
    harness.subprocess.emitData(`${data}${marker}`)
    await vi.waitFor(async () => {
      expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.data).toContain(marker)
    })
    // Stands in for batches spread past the 45 s cooldown.
    lastFullCheckpointAt.clear()
    expect(await write(id, { final: false, teardown: false })).toBe('done')
  }

  const reader: { detectColdRestore: (...args: unknown[]) => Promise<unknown> } = Reflect.get(
    adapter,
    'historyReader'
  )
  const rebuild = vi.spyOn(reader, 'detectColdRestore')

  await emitAndCheckpoint(`${SEEDED_ROWS.join('\r\n')}\r\n`, 'SEEDED')
  if (failFirstRebuild) {
    rebuild.mockResolvedValueOnce(null)
  }
  // 12 MiB crosses the 5 MiB log cap more than once.
  for (let batch = 0; batch < 12; batch += 1) {
    await emitAndCheckpoint(REPAINT, `BATCH_${batch}_END`)
  }

  expect(rebuild).toHaveBeenCalled()
  const history = (await adapter.getBufferSnapshot(id, { scrollbackRows: 5000 }))?.data ?? ''
  expect(history.match(/row-\d{4}/g)).toEqual(SEEDED_ROWS)
  expect(history.match(/BATCH_\d+_END/g)).toEqual(['BATCH_11_END'])
})
