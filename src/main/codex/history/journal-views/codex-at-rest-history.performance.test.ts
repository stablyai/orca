// Perf contract: warm unchanged Codex at-rest reopen costs 1 async fs.stat() with 0 readdir,
// 0 file opens/reads, 0 SQLite writes and 0 spawns; ENOENT holds a 30 s negative cooldown;
// close/abort mid-stat or mid-open ends immediately with 0 stale cache entries; decoded zstd/record bounds hold (#37263, #39805, #43833).

import type * as FsPromises from 'node:fs/promises'
import { mkdir, unlink } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
const resetCounts = () => Object.assign(fsCalls, ZERO_FS)
const runInput = (c: Awaited<ReturnType<typeof f.setupHarness>>, signal?: AbortSignal) => ({
  record: c.view,
  journal: c.journal,
  logger: c.logger,
  ...(signal ? { signal } : {})
})
const WITH_EXT = [
  ...f.BASE_ROWS,
  ...f.codexTurnRows('turn-1', 10, 'Terminal follow-up', 'Terminal reply')
]

beforeEach(() => {
  resetCounts()
  fsHang.stat = fsHang.open = false
})
afterEach(async () => {
  vi.useRealTimers()
  await f.cleanupHarnesses()
})

it('reopens unchanged Codex chat with 1 async stat and 0 readdir, opens, reads or writes', async () => {
  const chat = await f.setupHarness({ rows: WITH_EXT })
  const reconciler = createCodexAtRestHistoryReconciler()
  await reconciler.reconcile(runInput(chat))
  expect(await f.readTexts(chat.journal)).toContain('Terminal reply')
  const cursorAfterSync = chat.journal.cursor()
  const appendSpy = vi.spyOn(chat.journal, 'appendSteps')

  resetCounts()
  await reconciler.reconcile(runInput(chat))
  expect(fsCalls).toEqual(ONE_STAT)
  expect(appendSpy).not.toHaveBeenCalled()
  expect(chat.journal.cursor()).toEqual(cursorAfterSync)
  reconciler.forget(chat.view.sessionId)
  expect(reconciler.cacheSize).toBe(0)
})

it('holds ENOENT negative-lookup cooldown for 30 s before re-resolving on demand', async () => {
  let clock = f.TEST_NOW
  const chat = await f.setupHarness({ sessionId: 'codex-perf-enoent', writeTranscript: false })
  const reconciler = createCodexAtRestHistoryReconciler({ now: () => clock })
  await reconciler.reconcile(runInput(chat))
  expect(reconciler.cacheSize).toBe(1)

  await mkdir(chat.dayDir, { recursive: true })
  await f.writeRows(chat.transcriptPath, [
    ...f.BASE_ROWS,
    ...f.codexTurnRows('turn-1', 10, 'After cooldown', 'Caught up')
  ])
  clock += 29_999
  resetCounts()
  await reconciler.reconcile(runInput(chat))
  expect(fsCalls).toEqual(ZERO_FS)

  clock += 1
  await reconciler.reconcile(runInput(chat))
  expect(await f.readTexts(chat.journal)).toContain('Caught up')
})

it('aborts mid-open and mid-stat on close without writing a stale cache entry', async () => {
  const chat = await f.setupHarness({ sessionId: 'codex-perf-abort', rows: WITH_EXT })
  const reconciler = createCodexAtRestHistoryReconciler()
  const initialCursor = chat.journal.cursor()
  const abort = async (hang: 'open' | 'stat', expectReject: boolean) => {
    fsHang[hang] = true
    resetCounts()
    const ctrl = new AbortController()
    const flight = reconciler.reconcile(runInput(chat, ctrl.signal))
    await vi.waitFor(() => expect(fsCalls[hang]).toBe(1))
    reconciler.forget(chat.view.sessionId)
    ctrl.abort(new Error('session-closed-or-replaced'))
    await (expectReject ? expect(flight).rejects.toThrow('session-closed-or-replaced') : flight)
    fsHang[hang] = false
    expect(reconciler.cacheSize).toBe(0)
  }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await abort('open', false)
  vi.useRealTimers()
  expect(chat.journal.cursor()).toEqual(initialCursor)
  await reconciler.reconcile(runInput(chat))
  await abort('stat', true)
  expect(fsCalls).toEqual(ONE_STAT)
})

it('caches deterministic declines (in-progress, zstd cap, and regressed proof) against unchanged proof', async () => {
  let clock = f.TEST_NOW
  const chat = await f.setupHarness({
    sessionId: 'codex-perf-declined',
    rows: [
      ...f.BASE_ROWS,
      ...f.codexTurnRows('turn-1', 10, 'In progress', 'Partial', { complete: false })
    ]
  })
  const reconciler = createCodexAtRestHistoryReconciler({ now: () => clock })
  await reconciler.reconcile(runInput(chat))
  resetCounts()
  await reconciler.reconcile(runInput(chat))
  expect(fsCalls).toEqual(ONE_STAT)

  await f.writeRows(chat.transcriptPath, WITH_EXT)
  await reconciler.reconcile(runInput(chat))
  expect(await f.readTexts(chat.journal)).toContain('Terminal reply')

  // ENOENT -> 30 s -> truncated regressed proof is declined and cached at 1 stat.
  await unlink(chat.transcriptPath)
  await reconciler.reconcile(runInput(chat))
  clock += 30_000
  await f.writeRows(chat.transcriptPath, [f.metaRow()])
  await reconciler.reconcile(runInput(chat))
  resetCounts()
  await reconciler.reconcile(runInput(chat))
  expect(fsCalls).toEqual(ONE_STAT)

  const zstCap = await f.setupHarness({
    sessionId: 'codex-perf-zst-cap',
    compressed: true,
    rows: [...f.BASE_ROWS, ...f.codexTurnRows('turn-1', 10, 'Big', 'A'.repeat(2048))]
  })
  const bounded = createCodexAtRestHistoryReconciler({ maxBytes: 1024 })
  await bounded.reconcile(runInput(zstCap))
  expect(await f.readTexts(zstCap.journal)).toEqual(['Initial prompt', 'Initial reply'])
  resetCounts()
  await bounded.reconcile(runInput(zstCap))
  expect(fsCalls).toEqual(ONE_STAT)
})
