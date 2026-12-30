import '../../pty-subprocess/testing/mock-descendant-sweep'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'
import { readHistoryDepthFrom } from '../../history/restoration/terminal-history-depth'
import { readWslMoveSleptScrollbackFromHistory } from '../../../persistence/moving-wsl-projects/terminal-state/wsl-move-slept-scrollback'

const harness = registerDaemonPtyAdapterHarness('orca-deep-history-')
const size = { cols: 80, rows: 24, cwd: '/tmp' }
const periodic = { final: false, teardown: false }

beforeEach(() => readHistoryDepthFrom(() => 50_000))
afterEach(() => readHistoryDepthFrom(() => undefined))

async function print(sessionId: string, from: number, to: number, pad = ''): Promise<void> {
  const rows = Array.from({ length: to - from }, (_, i) => `row ${from + i};${pad}\r\n`)
  harness.subprocess.emitData(rows.join(''))
  await vi.waitFor(async () => {
    const seen = await harness.adapter.getBufferSnapshot(sessionId, { scrollbackRows: 24 })
    expect(seen?.data).toContain(`row ${to - 1};`)
  })
}

const rowsIn = (text = ''): number[] => [...text.matchAll(/row (\d+);/g)].map((row) => +row[1])
const upTo = (count: number): number[] => Array.from({ length: count }, (_, i) => i)

it('keeps every row of a deep terminal through saves, a quit and a reopen', async () => {
  const sessionId = 'deep'
  await harness.adapter.spawn({ ...size, sessionId })
  await print(sessionId, 0, 12_000)
  expect(rowsIn((await harness.adapter.spawn({ ...size, sessionId })).snapshot)).toEqual(
    upTo(12_000)
  )
  await print(sessionId, 12_000, 14_500)
  await harness.adapter.disconnectOnly()

  const reopened = new DaemonPtyAdapter(harness.options)
  try {
    expect(rowsIn((await reopened.spawn({ ...size, sessionId })).snapshot)).toEqual(upTo(14_500))
    const { historyReader } = reopened['parts']
    const saved = await historyReader!.detectColdRestore(sessionId)
    expect(rowsIn(saved?.snapshotAnsi)).toEqual(upTo(14_500))
  } finally {
    reopened.dispose()
  }
})

it('keeps the older rows of a deep terminal when a burst outruns what the terminal host holds', async () => {
  const sessionId = 'burst'
  await harness.adapter.spawn({ ...size, sessionId })
  await print(sessionId, 0, 12_000)
  await harness.adapter.spawn({ ...size, sessionId })
  // Over 2 MB at once.
  for (let row = 12_000; row < 48_000; row += 6000) {
    await print(sessionId, row, row + 6000, 'x'.repeat(60))
  }
  await harness.adapter.disconnectOnly()

  const saved = await harness.adapter['parts'].historyReader!.detectColdRestore(sessionId)
  const rows = rowsIn(saved?.snapshotAnsi)
  expect(rows.slice(0, 12_000)).toEqual(upTo(12_000))
  expect(rows.at(-1)).toBe(47_999)
})

it('saves other terminals while deep ones wait, and Sleep and an attach do not block each other', async () => {
  const { adapter } = harness
  const { checkpoints, deepSaves, needs, queue } = adapter['parts']
  await adapter.spawn({ ...size, sessionId: 'deep' })
  await print('deep', 0, 9000)
  await adapter.spawn({ ...size, sessionId: 'deep' })
  await print('deep', 9000, 9100)
  await adapter.spawn({ ...size, sessionId: 'small' })
  await print('small', 0, 50)
  needs.savedRows.set('small', 24)
  needs.lastFullAt.clear()
  needs.full.add('deep').add('small')

  const release = deepSaves.tryTake()!
  expect(await checkpoints.writeSessionCheckpoint('deep', periodic)).toBe('deferred')
  expect(await checkpoints.writeSessionCheckpoint('small', periodic)).toBe('done')
  const attach = adapter.spawn({ ...size, sessionId: 'deep' })
  await vi.waitFor(() => expect(queue['pending'].get('deep')).toBe(1))
  const sleep = adapter.shutdown('deep', { keepHistory: true })
  release()

  expect(rowsIn((await attach).snapshot)).toEqual(upTo(9100))
  await sleep
  const saved = await adapter['parts'].historyReader!.detectColdRestore('deep')
  expect(rowsIn(saved?.snapshotAnsi)).toEqual(upTo(9100))
})

it('lets a WSL move carry the newest rows of a deep terminal that is over its size limit', async () => {
  const { adapter, options } = harness
  const sessionId = 'box'
  await adapter.spawn({ ...size, cols: 160, sessionId })
  for (let row = 0; row < 42_000; row += 6000) {
    await print(sessionId, row, row + 6000, '\u2500'.repeat(145))
    await adapter.spawn({ ...size, cols: 160, sessionId })
  }
  await adapter.disconnectOnly()
  const reader = adapter['parts'].historyReader!
  const saved = await reader.detectColdRestore(sessionId)
  expect(Buffer.byteLength(saved!.snapshotAnsi)).toBeGreaterThan(16 * 1024 * 1024)

  const paneKey = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222'
  const pane = { paneKey, sessionId, workspaceId: 'workspace' }
  const spool = join(options.historyPath!, '..', 'spool')
  const moved = await readWslMoveSleptScrollbackFromHistory(reader, [pane], 'Ubuntu', spool)
  try {
    expect(moved.problems).toEqual([])
    const rows = rowsIn(readFileSync(moved.buffers.get(paneKey)!.path, 'utf8'))
    expect(rows).toEqual(upTo(42_000).slice(-5023))
  } finally {
    moved.dispose()
  }
})
