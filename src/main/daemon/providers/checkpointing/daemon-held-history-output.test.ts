import '../../pty-subprocess/testing/mock-descendant-sweep'
import { promises as fsPromises } from 'node:fs'
import { mkdir, readFile, rename, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { HistoryReader } from '../../history/restoration/history-reader'
import { getHistorySessionDirName } from '../../history/storage/history-paths'
import { registerDaemonPtyAdapterHarness } from '../testing/daemon-pty-adapter-harness.test-fixture'

const harness = registerDaemonPtyAdapterHarness('orca-held-history-')

afterEach(() => vi.restoreAllMocks())

const rowMarks = (tag: string, count: number): string[] =>
  Array.from({ length: count }, (_, row) => `${tag}-${row}-`)

async function startSavedSession(): Promise<{
  dir: string
  print: (tag: string, count: number) => Promise<void>
  save: () => Promise<'done' | 'deferred'>
  savedRows: () => Promise<string[]>
}> {
  const { adapter } = harness
  const { id } = await adapter.spawn({ cols: 80, rows: 24, sessionId: 'held', cwd: '/tmp' })
  const { checkpoints } = adapter['parts']
  const print = async (tag: string, count: number): Promise<void> => {
    harness.subprocess.emitData(`${rowMarks(tag, count).join('\r\n')}\r\n`)
    await vi.waitFor(async () => {
      expect((await adapter.getBufferSnapshot(id, { scrollbackRows: 24 }))?.data).toContain(
        `${tag}-${count - 1}-`
      )
    })
  }
  await adapter.getBufferSnapshot(id, { scrollbackRows: 5000 })
  await print('FIRST', 1500)
  expect(await checkpoints.writeSessionCheckpoint(id, { final: false, teardown: false })).toBe(
    'done'
  )
  return {
    dir: join(harness.options.historyPath, getHistorySessionDirName(id)),
    print,
    save: () => {
      // The pause after a refused full save would otherwise need real time.
      checkpoints['parts'].needs.lastFullAt.clear()
      return checkpoints.writeSessionCheckpoint(id, { final: false, teardown: false })
    },
    savedRows: async () => {
      const saved = await new HistoryReader(harness.options.historyPath).detectColdRestore(id)
      return saved?.snapshotAnsi.replaceAll('\x1b[H', '\n').match(/[A-Z]+-\d+-/g) ?? []
    }
  }
}

it('joins the old files again when they return after saves that could neither read nor replace them', async () => {
  const session = await startSavedSession()
  const files = ['checkpoint.json', 'output.log'].map((name) => join(session.dir, name))
  for (const file of files) {
    await rename(file, `${file}.away`)
    // A folder in its place can be neither read nor replaced.
    await mkdir(file)
  }
  const refused = vi
    .spyOn(fsPromises, 'mkdir')
    .mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
  await session.print('SECOND', 1500)
  await harness.adapter.getBufferSnapshot('held', { scrollbackRows: 5000 })
  for (let save = 0; save < 140; save += 1) {
    expect(await session.save()).toBe('deferred')
  }
  refused.mockRestore()

  for (const file of files) {
    await rmdir(file)
    await rename(`${file}.away`, file)
  }
  await session.print('THIRD', 1500)
  expect(await session.save()).toBe('done')

  expect(await session.savedRows()).toEqual([
    ...rowMarks('FIRST', 1500),
    ...rowMarks('SECOND', 1500),
    ...rowMarks('THIRD', 1500)
  ])
})

it('starts over only an unreadable log, and sets the old files aside', async () => {
  const session = await startSavedSession()
  await harness.adapter['parts'].checkpoints.takeSnapshotAndCheckpoint('held', { teardown: false })
  await session.print('LOGGED', 500)
  expect(await session.save()).toBe('done')
  const log = join(session.dir, 'output.log')
  const oldLog = await readFile(log, 'latin1')
  // A folder in its place can be neither read nor added to.
  await rename(log, `${log}.away`)
  await mkdir(log)
  await rename(`${log}.away`, join(log, 'old-output.log'))
  await session.print('SECOND', 1500)
  let saves = 1
  while ((await session.save()) === 'deferred' && saves < 150) {
    saves += 1
  }

  expect(saves).toBeGreaterThan(120)
  expect(saves).toBeLessThan(150)
  expect(await session.savedRows()).toEqual([
    ...rowMarks('FIRST', 1500),
    ...rowMarks('SECOND', 1500)
  ])
  expect(
    await readFile(join(session.dir, 'unreadable', 'output.log', 'old-output.log'), 'latin1')
  ).toBe(oldLog)

  await rm(log)
  await mkdir(join(log, 'not-a-log'), { recursive: true })
  await session.print('THIRD', 100)
  for (let save = 0; save < 20; save += 1) {
    expect(await session.save()).toBe('deferred')
  }
})

it('keeps the readable old rows when a log that refuses output is replaced', async () => {
  const session = await startSavedSession()
  vi.spyOn(fsPromises, 'appendFile').mockRejectedValue(
    Object.assign(new Error('EACCES'), { code: 'EACCES' })
  )
  await session.print('SECOND', 1500)
  let result = await session.save()
  for (let save = 0; save < 14 && result === 'deferred'; save += 1) {
    result = await session.save()
  }

  expect(result).toBe('done')
  expect(await session.savedRows()).toEqual([
    ...rowMarks('FIRST', 1500),
    ...rowMarks('SECOND', 1500)
  ])
})

it('saves a terminal again after its folder was deleted', async () => {
  const session = await startSavedSession()
  await rm(session.dir, { recursive: true })
  await session.print('SECOND', 1500)
  const results: string[] = []
  for (let save = 0; save < 15; save += 1) {
    results.push(await session.save())
  }

  expect(results.at(-1)).toBe('done')
  expect((await session.savedRows()).slice(-1500)).toEqual(rowMarks('SECOND', 1500))
})
