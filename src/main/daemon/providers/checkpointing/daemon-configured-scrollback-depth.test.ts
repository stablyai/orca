import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, expect, it, vi } from 'vitest'
import { HistoryReader } from '../../history/restoration/history-reader'
import { setHistoryRestoreScrollbackSource } from '../../history/restoration/history-restore-scrollback-rows'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-scrollback-depth-')

afterEach(() => setHistoryRestoreScrollbackSource(null))

it.each([
  { name: 'keeps the default depth', configured: 5_000, viewer: 5_000, expected: 5_000 },
  { name: 'keeps a raised setting', configured: 12_000, viewer: 12_000, expected: 12_000 },
  {
    name: 'keeps the depth a remote viewer told this host',
    configured: 5_000,
    viewer: 12_000,
    expected: 12_000
  }
])('$name when history is compacted, revealed and restored', async (scenario) => {
  let configured = scenario.configured
  setHistoryRestoreScrollbackSource(() => configured)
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
  const reveal = async (scrollbackRows: number): Promise<string[]> =>
    (await adapter.getBufferSnapshot(id, { scrollbackRows }))?.data.match(/row-\d{5}/g) ?? []
  // The blank prompt row leaves 23 output rows on screen above the scrollback.
  const newest = (depth: number): string[] =>
    Array.from(
      { length: depth + 23 },
      (_, i) => `row-${String(written - depth - 23 + i).padStart(5, '0')}`
    )

  await adapter.noteViewerDepth(id, scenario.viewer)
  await emit(4_000)
  // A reveal with no depth folds the history, as the periodic compaction does.
  await adapter.getBufferSnapshot(id)
  await emit(11_000)
  await adapter.getBufferSnapshot(id)
  expect(await reveal(scenario.viewer)).toEqual(newest(scenario.expected))

  // What a relaunch reads after a crash: checkpoint and log, without this app's memory.
  await emit(10)
  await appendToLog(id, { final: false, teardown: false })
  const restored = await new HistoryReader(harness.options.historyPath).detectColdRestore(id)
  expect(restored?.snapshotAnsi.match(/row-\d{5}/g)).toEqual(newest(scenario.expected))

  if (configured > 5_000) {
    await reveal(configured)
    configured = 5_000
    await emit(100)
    expect(await reveal(5_000)).toEqual(newest(5_000))
    expect(await reveal(12_000)).toEqual(newest(5_000))
  }
})
