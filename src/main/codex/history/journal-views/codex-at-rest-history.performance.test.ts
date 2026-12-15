// Perf contract: warm unchanged Codex at-rest reopen costs 1 async fs.stat() with 0 readdir,
// 0 file opens/reads, 0 SQLite writes and 0 spawns; ENOENT holds a 30 s negative cooldown;
// close/abort mid-stat or mid-open ends immediately with 0 stale cache entries; cold .zst avoids cross-home sync fs (#37263, #39805, #43833).

import type * as FsPromises from 'node:fs/promises'
import { mkdir, unlink } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { configureHostReadableTranscriptPathSources } from '../../../native-chat/transcript-discovery/host-readable-transcript-path'
import { createCodexAtRestHistoryReconciler } from './codex-at-rest-history'
import * as f from './codex-at-rest-history.test-fixture'

const ONE_STAT = { stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 }
const ZERO_FS = { stat: 0, lstat: 0, readdir: 0, open: 0, readFile: 0 }
const fsCalls = vi.hoisted(() => ({ stat: 0, lstat: 0, readdir: 0, open: 0, readFile: 0 }))
const fsHang = vi.hoisted(() => ({ stat: false, open: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const count =
    <K extends keyof typeof fsCalls>(k: K, fn: (...a: never[]) => unknown) =>
    (...a: never[]) => (fsCalls[k]++, fn(...a))
  return {
    ...actual,
    stat: count('stat', (...a: Parameters<typeof actual.stat>) =>
      fsHang.stat ? new Promise(() => {}) : actual.stat(...a)
    ),
    lstat: count('lstat', actual.lstat),
    readdir: count('readdir', actual.readdir),
    open: count('open', (...a: Parameters<typeof actual.open>) =>
      fsHang.open ? new Promise(() => {}) : actual.open(...a)
    ),
    readFile: count('readFile', actual.readFile)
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
  const chat = await f.setup({ sid: 'codex-perf-enoent', write: false })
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
  const chat = await f.setup({ sid: 'codex-perf-abort', rows: f.EXT })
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
})

it('caches deterministic declines and keeps cold .zst lookup single-home without cross-home sync fs', async () => {
  let clock = f.NOW
  const chat = await f.setup({
    sid: 'codex-perf-declined',
    rows: [...f.BASE, ...f.turn('turn-1', 10, 'In progress', 'Partial', { complete: false })]
  })
  const rec = createCodexAtRestHistoryReconciler({ now: () => clock })
  await f.sync(chat, rec)
  reset()
  await f.sync(chat, rec)
  expect(fsCalls).toEqual(ONE_STAT)

  await f.writeRows(chat.file, f.EXT)
  await f.sync(chat, rec)
  expect(await f.texts(chat.journal)).toContain('Ext reply')

  await unlink(chat.file)
  await f.sync(chat, rec)
  clock += 30_000
  await f.writeRows(chat.file, [f.meta()])
  await f.sync(chat, rec)
  reset()
  await f.sync(chat, rec)
  expect(fsCalls).toEqual(ONE_STAT)

  const zstCap = await f.setup({
    sid: 'codex-perf-zst-cap',
    zst: true,
    rows: [...f.BASE, ...f.turn('turn-1', 10, 'Big', 'A'.repeat(2048))]
  })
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
