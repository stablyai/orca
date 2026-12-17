// #70505 guards warm idle proof I/O, direct lookup, oversized reads and discovery past entry 4,096.
// Perf contract: warm unchanged Codex at-rest reopen costs 1 async fs.stat() with 0 readdir,
// 0 file opens/reads, 0 SQLite writes and 0 spawns; ENOENT holds a 30 s negative cooldown;
// close/abort mid-stat or mid-open ends immediately with 0 stale cache entries; cold .zst avoids cross-home sync fs (#37263, #39805, #43833).

import { basename, join } from 'node:path'
import type * as Directory from '../../../../shared/open-directory'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, rmdir, unlink, utimes } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { configureHostReadableTranscriptPathSources } from '../../../native-chat/transcript-discovery/host-readable-transcript-path'
import { readCodexRolloutBytes } from '../../../native-chat/transcript-history/codex/codex-rollout-history-stream'
import { createCodexAtRestHistoryReconciler } from './codex-at-rest-history'
import * as f from './__tests__/codex-at-rest-history-fixture'

const ONE_STAT = { stat: 1, lstat: 0, opendir: 0, readdir: 0, open: 0, readFile: 0 }
const ZERO_FS = { stat: 0, lstat: 0, opendir: 0, readdir: 0, open: 0, readFile: 0 }
const fsCalls = vi.hoisted(() => ({
  stat: 0,
  lstat: 0,
  opendir: 0,
  readdir: 0,
  open: 0,
  readFile: 0
}))
const directory = vi.hoisted(() => ({ size: 0, visited: 0, match: '' }))
const fsHang = vi.hoisted(() => ({ stat: false, open: false }))
vi.mock('../../../../shared/open-directory', async (importOriginal) => {
  const actual = await importOriginal<typeof Directory>()
  return {
    ...actual,
    openDirectory: (...args: Parameters<typeof actual.openDirectory>) => {
      fsCalls.opendir++
      if (!directory.size) {
        return actual.openDirectory(...args)
      }
      return (async function* () {
        for (let i = 0; i < directory.size; i++) {
          directory.visited++
          const name = i === 4096 && directory.match ? directory.match : `other-${i}.jsonl`
          yield { name, isDirectory: () => false, isFile: () => true }
        }
      })()
    }
  }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const a = await importOriginal<typeof FsPromises>()
  const c =
    <K extends keyof typeof fsCalls>(k: K, fn: (...x: never[]) => unknown) =>
    (...x: never[]) => (fsCalls[k]++, fn(...x))
  return {
    ...a,
    stat: c('stat', (...x: Parameters<typeof a.stat>) =>
      fsHang.stat ? new Promise(() => {}) : a.stat(...x)
    ),
    lstat: c('lstat', a.lstat),
    readdir: c('readdir', a.readdir),
    open: c('open', (...x: Parameters<typeof a.open>) =>
      fsHang.open ? new Promise(() => {}) : a.open(...x)
    ),
    readFile: c('readFile', a.readFile)
  }
})
const reset = () => Object.assign(fsCalls, ZERO_FS)

beforeEach(() => {
  reset()
  fsHang.stat = fsHang.open = false
})
afterEach(async () => {
  vi.useRealTimers()
  await f.cleanup()
})

it('reopens unchanged Codex chat with 1 async stat and 0 readdir, opens, reads or writes', async () => {
  const chat = await f.setup({ rows: f.EXT })
  const rec = createCodexAtRestHistoryReconciler()
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toContain('Ext reply')
  const cur = chat.journal.cursor()
  const spy = vi.spyOn(chat.journal, 'appendSteps')

  reset()
  await f.sync(chat, rec)
  expect(fsCalls).toEqual(ONE_STAT)
  expect(spy).not.toHaveBeenCalled()
  expect(chat.journal.cursor()).toEqual(cur)
  rec.forget(chat.view.sessionId)
  expect(rec.cacheSize).toBe(0)
})

it('holds ENOENT negative-lookup cooldown for 30 s before re-resolving on demand', async () => {
  let clock = f.NOW
  const chat = await f.setup({ write: false })
  const rec = createCodexAtRestHistoryReconciler({ now: () => clock })
  await f.sync(chat, rec)
  expect(rec.cacheSize).toBe(1)

  await mkdir(chat.dayDir, { recursive: true })
  await f.writeRows(chat.file, [...f.BASE, ...f.turn('turn-1', 10, 'After', 'Caught up')])
  clock += 29_999
  reset()
  await f.sync(chat, rec)
  expect(fsCalls).toEqual(ZERO_FS)

  clock += 1
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toContain('Caught up')
})

it('aborts mid-open and mid-stat on close without writing a stale cache entry', async () => {
  const chat = await f.setup({ rows: f.EXT })
  const rec = createCodexAtRestHistoryReconciler()
  const initCur = chat.journal.cursor()
  const abort = async (hang: 'open' | 'stat', reject: boolean) => {
    fsHang[hang] = true
    reset()
    const ctrl = new AbortController()
    const flight = f.sync(chat, rec, ctrl.signal)
    await vi.waitFor(() => expect(fsCalls[hang]).toBe(1))
    rec.forget(chat.view.sessionId)
    ctrl.abort(new Error('session-closed-or-replaced'))
    await (reject ? expect(flight).rejects.toThrow('session-closed-or-replaced') : flight)
    fsHang[hang] = false
    expect(rec.cacheSize).toBe(0)
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await abort('open', false)
  vi.useRealTimers()
  expect(chat.journal.cursor()).toEqual(initCur)
  await f.sync(chat, rec)
  await abort('stat', true)
  expect(fsCalls).toEqual(ONE_STAT)
  const rCtrl = new AbortController()
  fsHang.open = true
  const pending = readCodexRolloutBytes(chat.file, 0, { signal: rCtrl.signal })
    [Symbol.asyncIterator]()
    .next()
  rCtrl.abort(new Error('open-aborted'))
  await expect(pending).rejects.toThrow('open-aborted')
  fsHang.open = false
})

it('caches deterministic declines and keeps cold .zst lookup single-home without cross-home sync fs', async () => {
  let clock = f.NOW
  const incRows = [
    ...f.BASE,
    ...f.turn('turn-1', 10, 'In progress', 'Partial', { complete: false })
  ]
  const chat = await f.setup({ rows: incRows })
  const rec = createCodexAtRestHistoryReconciler({ now: () => clock })
  await f.sync(chat, rec)
  reset()
  await f.sync(chat, rec)
  expect(fsCalls).toEqual(ONE_STAT)
  await f.writeRows(chat.file, f.EXT)
  await f.sync(chat, rec)
  expect(fsCalls.open).toBe(1)
  expect(await f.texts(chat.journal)).toContain('Ext reply')
  await unlink(chat.file)
  await f.sync(chat, rec)
  clock += 30_000
  await f.writeRows(chat.file, [f.meta()])
  await f.sync(chat, rec)
  reset()
  await f.sync(chat, rec)
  expect(fsCalls).toEqual(ONE_STAT)

  const bigRows = [...f.BASE, ...f.turn('turn-1', 10, 'Big', 'A'.repeat(2048))]
  const zstCap = await f.setup({ zst: true, rows: bigRows })
  const extraHomes = vi.fn(() => [])
  configureHostReadableTranscriptPathSources({ getAdditionalCodexHomePaths: extraHomes })
  try {
    const bounded = createCodexAtRestHistoryReconciler({ maxBytes: 1024 })
    await f.sync(zstCap, bounded)
    expect(extraHomes).not.toHaveBeenCalled()
    expect(await f.texts(zstCap.journal)).toEqual(['Initial prompt', 'Initial reply'])
    reset()
    await f.sync(zstCap, bounded)
    expect(fsCalls).toEqual({ ...ONE_STAT, stat: 2 })
  } finally {
    configureHostReadableTranscriptPathSources({})
  }
})

it('rediscovers newer compressed history after the plain cooldown', async () => {
  let now = 0
  const rec = createCodexAtRestHistoryReconciler({ now: () => now })
  const chat = await f.setup()
  await f.sync(chat, rec)
  const twin = `${chat.file}.zst`
  await f.writeRows(twin, f.EXT, { zst: true })
  await utimes(twin, Date.now() / 1000 + 10, Date.now() / 1000 + 10)
  now = 29999
  reset()
  await f.sync(chat, rec)
  expect(fsCalls).toEqual(ONE_STAT)
  now++
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toContain('Ext reply')
})

function freezeProofClock() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(f.NOW)
}

it('checks unchanged warm leases with one stat, refreshes local baselines and never writes during proof', async () => {
  freezeProofClock()
  const chat = await f.setup()
  const rec = createCodexAtRestHistoryReconciler()
  const write = async (rows: typeof f.BASE, seconds: number) => {
    await f.writeRows(chat.file, rows)
    const time = f.NOW / 1000 + seconds
    await utimes(chat.file, time, time)
  }
  const input = {
    record: chat.view,
    journal: chat.journal,
    logger: chat.logger,
    committedAt: f.NOW + 7000
  }
  const append = vi.spyOn(chat.journal, 'appendSteps')
  await write(f.BASE, 6)
  expect(await rec.proveAdvance(input)).toBe(false)
  reset()
  expect(await rec.proveAdvance(input)).toBe(false)
  expect(fsCalls).toEqual(ONE_STAT)
  await write(f.EXT, 16)
  const onRevalidate = vi.fn<(verify: (signal: AbortSignal) => Promise<boolean>) => void>()
  expect(await rec.proveAdvance({ ...input, onRevalidate })).toBe(true)
  const verify = onRevalidate.mock.calls[0]![0]
  reset()
  expect(await verify(new AbortController().signal)).toBe(true)
  expect(fsCalls).toEqual({ ...ONE_STAT, stat: 2 })
  expect(append).not.toHaveBeenCalled()
  await f.appendTopoTurn(chat.journal, chat.view.sessionId, 'turn-1', 'Ext prompt', 'Ext reply')
  input.committedAt += 10000
  reset()
  expect(await rec.proveAdvance(input)).toBe(false)
  await write(f.EXT, 18)
  expect(await rec.proveAdvance(input)).toBe(false)
  expect(fsCalls).toEqual({ ...ONE_STAT, stat: 2 })
  await write([...f.EXT, ...f.turn('turn-2', 20, 'New', 'Next')], 27)
  expect(await rec.proveAdvance(input)).toBe(true)
  rec.clear()
  expect(rec.cacheSize).toBe(0)
})

it('uses the admitted live path for proof and after retirement, and refuses an unavailable twin', async () => {
  freezeProofClock()
  const chat = await f.setup({ rows: f.EXT })
  const rec = createCodexAtRestHistoryReconciler({ livePath: () => chat.file })
  await utimes(chat.file, new Date(f.NOW + 17000), new Date(f.NOW + 17000))
  const onRevalidate = vi.fn<(verify: (signal: AbortSignal) => Promise<boolean>) => void>()
  const input = {
    record: chat.view,
    journal: chat.journal,
    logger: chat.logger,
    committedAt: f.NOW + 7000,
    onRevalidate
  }
  reset()
  expect(await rec.proveAdvance(input)).toBe(true)
  const verify = onRevalidate.mock.calls[0]![0]
  await mkdir(`${chat.file}.zst`)
  await expect(verify(new AbortController().signal)).rejects.toThrow('transcript-not-regular-file')
  await rmdir(`${chat.file}.zst`)
  expect(await verify(new AbortController().signal)).toBe(true)
  const record = {
    ...chat.view,
    ownerObservation: {
      ...chat.view.ownerObservation,
      deathEvidence: {
        ownerFence: chat.view.currentFence,
        kind: 'exit-observed' as const,
        observedAt: f.NOW,
        detail: 'idle'
      }
    }
  }
  await rec.reconcile({ ...input, record })
  expect(fsCalls.readdir + fsCalls.opendir).toBe(0)
  expect(await f.texts(chat.journal)).toContain('Ext reply')
  rec.forget(chat.view.sessionId)
  await unlink(chat.file)
  reset()
  expect(await rec.proveAdvance(input)).toBe(false)
  expect(fsCalls.readdir + fsCalls.opendir).toBe(0)
})

it('rejects oversized plain growth before journal scans or payload reads and still promotes an eligible twin', async () => {
  freezeProofClock()
  const chat = await f.setup()
  const rec = createCodexAtRestHistoryReconciler({ maxBytes: Buffer.byteLength(f.toJsonl(f.EXT)) })
  const input = {
    record: chat.view,
    journal: chat.journal,
    logger: chat.logger,
    committedAt: f.NOW + 7000
  }
  const scan = vi.spyOn(chat.journal.reads, 'codexHistory')
  for (const n of [1000, 10000]) {
    await f.writeRows(chat.file, [...f.EXT, f.ev(18, { text: 'x'.repeat(n) })])
    await utimes(chat.file, new Date(f.NOW + 19000), new Date(f.NOW + 19000))
    reset()
    expect(await rec.proveAdvance(input)).toBe(false)
    expect(fsCalls.open + fsCalls.readFile).toBe(0)
    expect(scan).not.toHaveBeenCalled()
  }
  await f.writeRows(`${chat.file}.zst`, f.EXT, { zst: true })
  await utimes(`${chat.file}.zst`, new Date(f.NOW + 20000), new Date(f.NOW + 20000))
  await f.writeRows(chat.file, [...f.EXT, f.ev(18, { text: 'x'.repeat(20000) })])
  await utimes(chat.file, new Date(f.NOW + 19000), new Date(f.NOW + 19000))
  expect(await rec.proveAdvance(input)).toBe(true)
})

it('streams a missing-path search once and still finds a rollout beyond the first yield', async () => {
  freezeProofClock()
  const chat = await f.setup()
  const input = {
    record: chat.view,
    journal: chat.journal,
    logger: chat.logger,
    committedAt: f.NOW + 7000
  }
  try {
    for (const size of [20000, 200000]) {
      const rec = createCodexAtRestHistoryReconciler()
      directory.size = size
      directory.visited = 0
      reset()
      expect(await rec.proveAdvance(input)).toBe(false)
      expect(await rec.proveAdvance(input)).toBe(false)
      expect(directory.visited).toBe(size)
      expect(fsCalls).toEqual({ ...ZERO_FS, opendir: 1 })
      const direct = createCodexAtRestHistoryReconciler({ livePath: () => chat.file })
      directory.visited = 0
      expect(await direct.proveAdvance(input)).toBe(false)
      expect(directory.visited).toBe(0)
    }
    directory.match = basename(chat.file).replace('.jsonl', '.JSONL')
    const file = join(chat.dayDir, '..', '..', '..', directory.match)
    await f.writeRows(file, f.EXT)
    await utimes(file, new Date(f.NOW + 17000), new Date(f.NOW + 17000))
    directory.visited = 0
    expect(await createCodexAtRestHistoryReconciler().proveAdvance(input)).toBe(true)
    expect(directory.visited).toBe(4097)
  } finally {
    directory.match = ''
    directory.size = 0
  }
})
