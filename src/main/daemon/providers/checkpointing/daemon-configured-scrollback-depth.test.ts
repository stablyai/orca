import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, expect, it, vi } from 'vitest'
import { HistoryReader } from '../../history/restoration/history-reader'
import { setHistoryRestoreScrollbackSource } from '../../history/restoration/history-restore-scrollback-rows'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-scrollback-depth-')

afterEach(() => setHistoryRestoreScrollbackSource(null))

it.each([
  { name: 'keeps the default depth', configured: 5_000 },
  { name: 'keeps a raised setting', configured: 10_000 }
])('$name when history is compacted, revealed and restored', async ({ configured }) => {
  // The setting is raised after the session started.
  let setting = 5_000
  setHistoryRestoreScrollbackSource(() => setting)
  const { adapter } = harness
  const { id } = await adapter.spawn({ cols: 80, rows: 24, sessionId: 'deep', cwd: '/tmp' })
  let written = 0
  const emit = async (rows: number): Promise<void> => {
    const lines = Array.from(
      { length: rows },
      (_, i) => `row-${String(written + i).padStart(5, '0')}`
    )
    written += rows
    harness.subprocess.emitData(`${lines.join('\r\n')}\r\n`)
    await vi.waitFor(async () => {
      const live = await adapter.getBufferSnapshot(id, { scrollbackRows: 24 })
      expect(live?.data).toContain(lines.at(-1))
    })
  }
  const appendToLog: (
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ) => Promise<'done' | 'deferred'> = Reflect.get(adapter, 'writeSessionCheckpoint').bind(adapter)
  const reveal = async (): Promise<string[]> =>
    (await adapter.getBufferSnapshot(id, { scrollbackRows: configured }))?.data.match(
      /row-\d{5}/g
    ) ?? []
  // The blank prompt row leaves 23 output rows on screen above the scrollback.
  const newest = Array.from(
    { length: configured + 23 },
    (_, i) => `row-${String(15_000 - configured - 23 + i).padStart(5, '0')}`
  )

  await emit(4_000)
  // A reveal folds the history, as the periodic compaction does.
  await reveal()
  setting = configured
  await emit(10_990)
  await reveal()
  await emit(10)
  expect(await reveal()).toEqual(newest)

  // What a relaunch reads after a crash: checkpoint and log, without this app's memory.
  await appendToLog(id, { final: false, teardown: false })
  const restored = await new HistoryReader(harness.options.historyPath).detectColdRestore(id)
  expect(restored?.snapshotAnsi.match(/row-\d{5}/g)).toEqual(newest)
})
