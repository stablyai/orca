import '../../pty-subprocess/testing/mock-descendant-sweep'
import { promises as fsPromises } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { HistoryReader, TerminalHistoryLockedError } from '../../history/restoration/history-reader'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-checkpoint-deferred-')

const LINE = `${'x'.repeat(78)}\r\n`
// 1 MiB stays under the daemon's 2 MiB pending-output cap, so a drain returns every record.
const MIB_OF_OUTPUT = LINE.repeat(Math.ceil((1024 * 1024) / LINE.length))

afterEach(() => vi.restoreAllMocks())

const rowMarks = (tag: string, count: number): string[] =>
  Array.from({ length: count }, (_, row) => `${tag}-${row}-`)

const markedRows = (tag: string, count: number, padding = ''): string =>
  rowMarks(tag, count)
    .map((mark) => `${mark}${padding}\r\n`)
    .join('')

async function savedRows(id: string): Promise<string[]> {
  const saved = await new HistoryReader(harness.options.historyPath!).detectColdRestore(id)
  return saved?.snapshotAnsi.match(/[A-Z]+-\d+-/g) ?? []
}

/** Refuses until restored: Windows tries a locked file several times per save. */
function refuseAppends(): () => void {
  const realAppend = fsPromises.appendFile
  let isFirst = true
  const append = vi.spyOn(fsPromises, 'appendFile').mockImplementation(async (path, data) => {
    if (isFirst) {
      isFirst = false
      await realAppend(path, String(data).slice(0, 40))
    }
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
  })
  return () => append.mockRestore()
}

async function spawnCoolingDownSession(cols = 80): Promise<{
  id: string
  emitSettled: (data: string, marker: string) => Promise<void>
  writeSessionCheckpoint: () => Promise<'done' | 'deferred'>
}> {
  const { adapter } = harness
  const { id } = await adapter.spawn({ cols, rows: 24, sessionId: 'deferred', cwd: '/tmp' })
  const { checkpoints } = adapter['parts']
  const emitSettled = async (data: string, marker: string): Promise<void> => {
    for (let at = 0; at < data.length; at += 65_536) {
      harness.subprocess.emitData(data.slice(at, at + 65_536))
    }
    harness.subprocess.emitData(`${marker}\r\n`)
    await vi.waitFor(async () => {
      expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.data).toContain(marker)
    })
  }

  await emitSettled('', 'BEFORE_COOLDOWN')
  // A history-sized read commits a full checkpoint, which starts the cooldown.
  expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 5000 }))?.data).toContain(
    'BEFORE_COOLDOWN'
  )
  return {
    id,
    emitSettled,
    writeSessionCheckpoint: () =>
      checkpoints.writeSessionCheckpoint(id, { final: false, teardown: false })
  }
}

it('keeps the full history depth, each line once, when a burst overflowed the pending queue', async () => {
  const session = await spawnCoolingDownSession()

  // Undrained output past the cap makes the daemon drop some, so the drain reports lost records.
  let burst = ''
  for (let line = 1; line <= 40_000; line += 1) {
    burst += `${`burst-${line}-`.padEnd(78, 'x')}\r\n`
  }
  for (let at = 0; at < burst.length; at += 4_099) {
    harness.subprocess.emitData(burst.slice(at, at + 4_099))
  }
  await session.emitSettled('', 'AFTER_OVERFLOW')
  expect(await session.writeSessionCheckpoint()).toBe('deferred')

  const snapshot = await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
  expect(snapshot?.data).toContain('AFTER_OVERFLOW')
  const lines = [...(snapshot?.data ?? '').matchAll(/burst-(\d+)-/g)].map((match) =>
    Number(match[1])
  )
  expect(lines.length).toBeGreaterThan(5_000)
  expect(lines).toEqual(lines.map((_, index) => 40_000 - lines.length + 1 + index))
})

it.each([
  ['keeps the saved rows, with a note at the gap,', '', true],
  ['does not bring cleared rows back', '\x1b[2J\x1b[3J\x1b[H', false]
])('%s when a burst of wide rows overflowed the pending queue', async (_name, clear, keeps) => {
  const session = await spawnCoolingDownSession(900)
  await session.emitSettled(markedRows('OLD', 300), 'SAVED')
  expect(await session.writeSessionCheckpoint()).toBe('done')

  await session.emitSettled(clear + markedRows('NEW', 3000, 'x'.repeat(850)), 'AFTER_WIDE')
  harness.adapter['parts'].needs.lastFullAt.clear()
  expect(await session.writeSessionCheckpoint()).toBe('done')

  const old = rowMarks('OLD', 300)
  const rows = await savedRows(session.id)
  expect(rows.slice(0, old.length).join() === old.join()).toBe(keeps)
  expect(rows.filter((row) => row.startsWith('OLD'))).toHaveLength(keeps ? 300 : 0)
  expect(rows.at(-1)).toBe('NEW-2999-')
  const saved = await new HistoryReader(harness.options.historyPath).detectColdRestore(session.id)
  expect(saved?.snapshotAnsi.includes('missing here]')).toBe(keeps)
})

it('still saves the screen when the kept burst would not fit one reply with it', async () => {
  const session = await spawnCoolingDownSession(350)

  const cell = (seed: number): string => {
    const color = `${100 + (seed % 150)};${100 + ((seed * 7) % 150)};${100 + ((seed * 11) % 150)}`
    return `\x1b[38;2;${color};48;2;${color}m\u2580`
  }
  for (let row = 1; row <= 1_100; row += 1) {
    const cells = Array.from({ length: 330 }, (_, column) => cell(row + column * 3)).join('')
    harness.subprocess.emitData(`row-${row}-${cells}\x1b[0m\r\n`)
  }
  await session.emitSettled('', 'AFTER_COLOR')

  const snapshot = await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
  expect(snapshot?.data).toContain('AFTER_COLOR')
  await expect(session.writeSessionCheckpoint()).resolves.toBe('done')
  const saved = await new HistoryReader(harness.options.historyPath).detectColdRestore(session.id, {
    ignoreCleanEnd: true
  })
  expect(saved?.snapshotAnsi).toContain('row-1100-')
})

it('keeps output drained into a full incremental log during checkpoint cooldown in the next history snapshot', async () => {
  const session = await spawnCoolingDownSession()

  // Each drained MiB appends to the log until its 5 MiB cap makes the append need a checkpoint.
  let marker = ''
  let result: 'done' | 'deferred' = 'done'
  for (let batch = 0; batch < 8 && result === 'done'; batch += 1) {
    marker = `LOG_BATCH_${batch}`
    await session.emitSettled(MIB_OF_OUTPUT, marker)
    result = await session.writeSessionCheckpoint()
  }
  expect(result).toBe('deferred')

  const snapshot = await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
  expect(snapshot?.data).toContain(marker)
})

it.each([
  { by: 'the next save', isShown: false },
  { by: 'showing the tab', isShown: true }
])(
  'saves output again by $by after the disk refused an append and wrote part of it',
  async ({ isShown }) => {
    const session = await spawnCoolingDownSession()
    const allowAppends = refuseAppends()

    // More rows than the daemon keeps, so its screen alone could not repair the files.
    await session.emitSettled(markedRows('FIRST', 1500), 'AFTER_FIRST')
    expect(await session.writeSessionCheckpoint()).toBe('deferred')
    await session.emitSettled(markedRows('SECOND', 1500), 'AFTER_SECOND')
    if (!isShown) {
      expect(await session.writeSessionCheckpoint()).toBe('deferred')
    }
    allowAppends()
    await (isShown
      ? harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
      : session.writeSessionCheckpoint())
    // The second round was left in the terminal host until the first one was written.
    expect(await session.writeSessionCheckpoint()).toBe('done')

    expect(await savedRows(session.id)).toEqual([
      ...rowMarks('FIRST', 1500),
      ...rowMarks('SECOND', 1500)
    ])
  }
)

it('keeps the older rows when output the disk refused no longer fits the log', async () => {
  const session = await spawnCoolingDownSession(900)
  const wide = 'x'.repeat(870)
  for (const [tag, marker] of [
    ['OLD', 'AFTER_OLD'],
    ['MORE', 'AFTER_MORE']
  ]) {
    await session.emitSettled(markedRows(tag, 1300, wide), marker)
    expect(await session.writeSessionCheckpoint()).toBe('done')
  }
  const allowAppends = refuseAppends()
  await session.emitSettled(markedRows('REFUSED', 2000, wide), 'AFTER_REFUSED')
  expect(await session.writeSessionCheckpoint()).toBe('deferred')
  allowAppends()
  await session.emitSettled(markedRows('NEW', 1500, wide), 'AFTER_NEW')
  await session.writeSessionCheckpoint()
  await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })

  expect((await savedRows(session.id)).slice(-4800)).toEqual([
    ...rowMarks('MORE', 1300),
    ...rowMarks('REFUSED', 2000),
    ...rowMarks('NEW', 1500)
  ])
})

it.each([
  { output: 'some output', cols: 80, padding: '', first: 1500, kept: 1500 },
  {
    output: 'more than the terminal host keeps',
    cols: 900,
    padding: 'x'.repeat(870),
    first: 3000,
    kept: 1000
  }
])(
  'saves $output again after the disk refused a full save',
  async ({ cols, padding, first, kept }) => {
    const session = await spawnCoolingDownSession(cols)
    const realWrite = fsPromises.writeFile
    const write = vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (path, ...rest) => {
      if (String(path).endsWith('checkpoint.json.tmp')) {
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
      }
      await realWrite(path, ...rest)
    })

    await session.emitSettled(markedRows('FIRST', first, padding), 'AFTER_FIRST')
    await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
    write.mockRestore()
    await session.emitSettled(markedRows('SECOND', 1500), 'AFTER_SECOND')
    expect(await session.writeSessionCheckpoint()).toBe('done')

    const saved = await savedRows(session.id)
    expect(new Set(saved).size).toBe(saved.length)
    expect(saved.slice(-1500 - kept)).toEqual([
      ...rowMarks('FIRST', first).slice(-kept),
      ...rowMarks('SECOND', 1500)
    ])
  }
)

it('leaves what a refused save held out of a new shell on the same tab', async () => {
  const session = await spawnCoolingDownSession(900)
  await session.emitSettled(markedRows('SAVED', 400), 'AFTER_SAVED')
  expect(await session.writeSessionCheckpoint()).toBe('done')
  const realWrite = fsPromises.writeFile
  const write = vi.spyOn(fsPromises, 'writeFile').mockImplementation(async (path, ...rest) => {
    if (String(path).endsWith('checkpoint.json.tmp')) {
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    }
    await realWrite(path, ...rest)
  })
  await session.emitSettled(markedRows('LOST', 3000, 'x'.repeat(870)), 'AFTER_LOST')
  await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
  write.mockRestore()

  harness.subprocess.forceKill()
  await harness.adapter.spawn({ cols: 900, rows: 24, sessionId: session.id, cwd: '/tmp' })
  await session.emitSettled(markedRows('NEW', 40), 'AFTER_NEW')
  const read = vi
    .spyOn(HistoryReader.prototype, 'detectColdRestore')
    .mockRejectedValue(new TerminalHistoryLockedError())
  await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })
  read.mockRestore()
  await harness.adapter.getBufferSnapshot(session.id, { scrollbackRows: 5000 })

  // The saved rows come back only if the app saw the new shell before the old one's exit.
  const saved = await savedRows(session.id)
  expect(saved.filter((row) => !row.startsWith('SAVED'))).toEqual(rowMarks('NEW', 40))
})
