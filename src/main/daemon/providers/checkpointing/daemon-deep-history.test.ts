import '../../pty-subprocess/testing/mock-descendant-sweep'
import { readFileSync, statSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'
import { TerminalHistoryLockedError } from '../../history/restoration/history-reader'
import { getHistorySessionDirName } from '../../history/storage/history-paths'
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
  }, 10_000)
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

it.each([
  ['default', undefined],
  ['deep', 50_000]
])('keeps the rows around a log that was cut short, %s setting', async (_, depth) => {
  readHistoryDepthFrom(() => depth)
  const sessionId = 'cut'
  const { checkpoints, historyReader } = harness.adapter['parts']
  await harness.adapter.spawn({ ...size, sessionId })
  await print(sessionId, 0, 3000)
  await checkpoints.takeSnapshotAndCheckpoint(sessionId, { teardown: false })
  await print(sessionId, 3000, 3200)
  await checkpoints.writeSessionCheckpoint(sessionId, periodic)
  await print(sessionId, 3200, 3300)
  await checkpoints.writeSessionCheckpoint(sessionId, periodic)
  const log = join(harness.options.historyPath, getHistorySessionDirName(sessionId), 'output.log')
  truncateSync(log, statSync(log).size - 5)
  await print(sessionId, 3300, 3400)
  await harness.adapter.disconnectOnly()

  expect(rowsIn((await historyReader!.detectColdRestore(sessionId))?.snapshotAnsi)).toEqual(
    upTo(3400)
  )
})

it.each([
  ['inside', 5],
  ['right behind the header of', 0]
])('keeps saving a running shell when the app died %s a log entry', async (_, cutBytes) => {
  const sessionId = 'killed'
  const { checkpoints, historyManager } = harness.adapter['parts']
  await harness.adapter.spawn({ ...size, sessionId })
  await print(sessionId, 0, 3000)
  await checkpoints.takeSnapshotAndCheckpoint(sessionId, { teardown: false })
  await print(sessionId, 3000, 3200)
  await checkpoints.writeSessionCheckpoint(sessionId, periodic)
  const log = join(harness.options.historyPath, getHistorySessionDirName(sessionId), 'output.log')
  const headerEnd = statSync(log).size + 9
  harness.subprocess.emitData('\x1b[H\x1b[2J\x1b[3J')
  await print(sessionId, 3200, 3300)
  await checkpoints.writeSessionCheckpoint(sessionId, periodic)
  truncateSync(log, cutBytes ? statSync(log).size - cutBytes : headerEnd)
  // A killed app does not mark its histories as ended.
  historyManager!['writers'].clear()
  harness.adapter.dispose()

  const next = new DaemonPtyAdapter(harness.options)
  try {
    await next.spawn({ ...size, sessionId })
    harness.subprocess.emitData('row 3300;\r\n')
    await vi.waitFor(async () => {
      const seen = await next.getBufferSnapshot(sessionId, { scrollbackRows: 24 })
      expect(seen?.data).toContain('row 3300;')
    }, 10_000)
    await next.disconnectOnly()
    const saved = await next['parts'].historyReader!.detectColdRestore(sessionId)
    expect(rowsIn(saved?.snapshotAnsi)).toEqual(upTo(3301).slice(3200))
  } finally {
    next.dispose()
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
  // The dropped middle must not look like complete output.
  const jumps = rows.slice(1).filter((row, i) => row !== rows[i] + 1)
  expect(jumps).toHaveLength(1)
  const between = saved?.snapshotAnsi.split(`row ${jumps[0]};`)[0].split('row 11999;')[1]
  expect(between).toContain('missing here]')
})

it.each([
  ['dropped', 12_500],
  ['kept', 47_500]
])(
  'does not bring cleared rows back when the clear is in the %s part of a burst',
  async (_, at) => {
    const sessionId = 'cleared'
    await harness.adapter.spawn({ ...size, sessionId })
    await print(sessionId, 0, 12_000)
    await harness.adapter.spawn({ ...size, sessionId })
    const pad = 'x'.repeat(60)
    await print(sessionId, 12_000, at, pad)
    harness.subprocess.emitData('\x1b[2J\x1b[3J\x1b[H')
    for (let row = at; row < 48_000; row += 6000) {
      await print(sessionId, row, Math.min(row + 6000, 48_000), pad)
    }
    await harness.adapter.disconnectOnly()

    const saved = await harness.adapter['parts'].historyReader!.detectColdRestore(sessionId)
    const rows = rowsIn(saved?.snapshotAnsi)
    expect(rows[0]).toBeGreaterThanOrEqual(at)
    expect(rows.at(-1)).toBe(47_999)
  }
)

it.each([
  ['keeps rows below a full-screen program that clears itself', '\x1b[?1049h', '\x1b[?1049h', true],
  ['forgets cleared rows when a shell leaves a screen it never entered', '', '\x1b[?1049l', false]
])('%s in a burst', async (_, before, after, keeps) => {
  const sessionId = 'screens'
  await harness.adapter.spawn({ ...size, sessionId })
  await print(sessionId, 0, 8000)
  await harness.adapter.spawn({ ...size, sessionId })
  harness.subprocess.emitData(before)
  await harness.adapter['parts'].checkpoints.writeSessionCheckpoint(sessionId, periodic)
  harness.subprocess.emitData(`\x1b[2J\x1b[3J${after}`)
  for (let row = 8000; row < 44_000; row += 6000) {
    await print(sessionId, row, row + 6000, 'x'.repeat(60))
  }
  harness.subprocess.emitData('\x1b[?1049l')
  await print(sessionId, 44_000, 44_010)
  await harness.adapter.disconnectOnly()

  const saved = await harness.adapter['parts'].historyReader!.detectColdRestore(sessionId)
  const rows = rowsIn(saved?.snapshotAnsi)
  expect(rows.filter((row) => row < 8000)).toEqual(keeps ? upTo(8000) : [])
  expect(rows).toEqual(expect.arrayContaining(upTo(44_010).slice(44_000)))
})

it.each([
  [50_000, ''],
  [50_000, '\x1b[2J\x1b[3J\x1b[H'],
  [5000, '\x1b[2J\x1b[3J\x1b[H']
])('repairs output of a lost reply at quit, depth %i, after %j', async (depth, clear) => {
  readHistoryDepthFrom(() => depth)
  const sessionId = 'gap'
  await harness.adapter.spawn({ ...size, sessionId })
  await print(sessionId, 0, 4000)
  await harness.adapter.spawn({ ...size, sessionId })
  const { checkpoints, client } = harness.adapter['parts']
  await print(sessionId, 4000, 4100)
  await checkpoints.writeSessionCheckpoint(sessionId, periodic)

  harness.subprocess.emitData(clear)
  await print(sessionId, 4100, 4200)
  const request = client.request.bind(client)
  vi.spyOn(client, 'request').mockImplementationOnce(async (...args) => {
    await request(...args)
    throw new Error('lost reply')
  })
  await expect(checkpoints.writeSessionCheckpoint(sessionId, periodic)).rejects.toThrow('lost')
  await print(sessionId, 4200, 4300)
  await checkpoints.writeSessionCheckpoint(sessionId, periodic)
  await print(sessionId, 4300, 4400)
  await harness.adapter.disconnectOnly()

  const saved = await harness.adapter['parts'].historyReader!.detectColdRestore(sessionId)
  expect(rowsIn(saved?.snapshotAnsi)).toEqual(upTo(4400).slice(clear ? 4100 : 0))
})

it('does not bring back rows cleared in a woken terminal before its first save', async () => {
  const { adapter } = harness
  const sessionId = 'woken'
  await adapter.spawn({ ...size, sessionId })
  for (let row = 0; row < 8000; row += 1000) {
    await print(sessionId, row, row + 1000)
    await adapter['parts'].checkpoints.writeSessionCheckpoint(sessionId, periodic)
  }
  await adapter.shutdown(sessionId, { keepHistory: true, immediate: true })
  await adapter.spawn({ ...size, sessionId })
  harness.subprocess.emitData('\x1b[2J\x1b[3J\x1b[H')
  for (let row = 8000; row < 44_000; row += 6000) {
    await print(sessionId, row, row + 6000, 'x'.repeat(60))
  }
  await adapter.disconnectOnly()

  const rows = rowsIn(
    (await adapter['parts'].historyReader!.detectColdRestore(sessionId))?.snapshotAnsi
  )
  expect(rows[0]).toBeGreaterThanOrEqual(8000)
  expect(rows.at(-1)).toBe(43_999)
})

it.each([
  ['', 4400],
  ['\x1b[2J\x1b[3J\x1b[H', 4400],
  ['\x1b[2J\x1b[3J\x1b[H', 40_300],
  ['', 40_300]
])(
  'fills or marks the gap of a lost reply when the files are locked right after it, after %j, %i rows',
  async (clear, end) => {
    const sessionId = 'gap-locked'
    await harness.adapter.spawn({ ...size, sessionId })
    await print(sessionId, 0, 4100)
    const isMarked = end > 4400 && !clear
    if (isMarked) {
      // The note must not land on the text around the cursor.
      harness.subprocess.emitData('\x1b[10A')
    }
    await harness.adapter.spawn({ ...size, sessionId })
    const { checkpoints, client, historyReader, needs } = harness.adapter['parts']
    const save = async (): Promise<string> => {
      needs.lastFullAt.clear()
      return await checkpoints.writeSessionCheckpoint(sessionId, periodic)
    }
    harness.subprocess.emitData(clear)
    await print(sessionId, 4100, 4200)
    const request = client.request.bind(client)
    vi.spyOn(client, 'request').mockImplementationOnce(async (...args) => {
      await request(...args)
      throw new Error('lost reply')
    })
    await expect(save()).rejects.toThrow('lost')
    await print(sessionId, 4200, 4300)
    vi.spyOn(historyReader!, 'detectColdRestore').mockRejectedValueOnce(
      new TerminalHistoryLockedError()
    )
    expect(await save()).toBe('deferred')
    for (let row = 4300; row < end; row += 6000) {
      await print(sessionId, row, Math.min(row + 6000, end), end > 4400 ? 'x'.repeat(60) : '')
    }
    expect(await save()).toBe('done')

    const saved = (await historyReader!.detectColdRestore(sessionId))?.snapshotAnsi
    const rows = rowsIn(saved)
    if (end > 4400) {
      // The burst pushed the lost rows out of the terminal host, but not the kept ones.
      const older = clear ? [] : upTo(4100)
      expect(rows.slice(0, older.length + 100)).toEqual([...older, ...upTo(4300).slice(4200)])
      if (isMarked) {
        expect(saved?.split('row 4200;')[0].split('row 4099;')[1]).toContain('missing here]')
      }
      expect(rows.at(-1)).toBe(end - 1)
    } else {
      expect(rows).toEqual(upTo(end).slice(clear ? 4100 : 0))
    }
  }
)

it('keeps a joined burst within the chosen depth', async () => {
  readHistoryDepthFrom(() => 25_000)
  const sessionId = 'bounded'
  await harness.adapter.spawn({ ...size, sessionId })
  await print(sessionId, 0, 12_000)
  await harness.adapter.spawn({ ...size, sessionId })
  for (let row = 12_000; row < 48_000; row += 6000) {
    await print(sessionId, row, row + 6000, 'x'.repeat(60))
  }
  await harness.adapter.disconnectOnly()

  const checkpoint = JSON.parse(
    readFileSync(
      join(harness.adapter['parts'].historyManager!['sessionDir'](sessionId), 'checkpoint.json'),
      'utf8'
    )
  )
  const rows = rowsIn(checkpoint.snapshotAnsi)
  expect(checkpoint.scrollbackLines).toBeLessThanOrEqual(25_000)
  expect(rows.length).toBeGreaterThan(24_900)
  expect(rows[0]).toBeLessThan(12_000)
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

it('lets a WSL move carry the newest rows of a deep terminal whose text reached the size limit', async () => {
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
  const savedBytes = Buffer.byteLength(saved!.snapshotAnsi)
  expect(savedBytes).toBeGreaterThan(15 * 1024 * 1024)
  expect(savedBytes).toBeLessThan(17 * 1024 * 1024)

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
