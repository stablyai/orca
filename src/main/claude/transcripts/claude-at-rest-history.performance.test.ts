// Perf contract: warm unchanged Claude at-rest reopen costs 1 async fs.stat() with 0 readdir,
// 0 file opens/reads, 0 SQLite writes and 0 spawns; ENOENT holds a 30 s negative cooldown;
// close/abort mid-stat or mid-read ends immediately and writes no stale cache stamp (#37263, #39805, #43833).

import type * as FsPromises from 'node:fs/promises'
import { mkdir, unlink } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClaudeAtRestHistoryReconciler } from './claude-at-rest-history'
import * as fixture from './claude-at-rest-history.test-fixture'

const {
  BASE_CLAUDE_ROWS,
  claudePrompt,
  claudeReply,
  claudeTurn,
  readTexts,
  TEST_NOW,
  writeClaudeRows
} = fixture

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
const resetCounts = () => {
  fsCalls.stat = fsCalls.lstat = fsCalls.readdir = fsCalls.open = fsCalls.readFile = 0
}
beforeEach(() => {
  resetCounts()
  fsHang.stat = fsHang.open = false
})
afterEach(async () => {
  vi.useRealTimers()
  await fixture.cleanupClaudeAtRestHarnesses()
})

const WITH_EXTERNAL_TURN = [
  ...BASE_CLAUDE_ROWS,
  ...claudeTurn('1', 'd0', 10, 'Terminal follow-up', 'Terminal reply')
]

it.each([
  { launchDirectory: '/repo', transcriptCwd: '/repo' },
  { launchDirectory: '/abcd'.repeat(52), transcriptCwd: `${'-abcd'.repeat(40)}-hw3q9s` }
])(
  'reopens worktree bucket %# with one stat and no directory scan, reads or writes',
  async (paths) => {
    const { view, journal, logger } = await fixture.setupClaudeAtRestHarness({
      ...paths,
      unpinned: true,
      rows: WITH_EXTERNAL_TURN
    })
    const reconciler = createClaudeAtRestHistoryReconciler()

    await reconciler.reconcile({ record: view, journal, logger })
    expect(fsCalls.readdir).toBe(0)
    expect(await readTexts(journal)).toContain('Terminal reply')
    const cursorAfterSync = journal.cursor()
    const appendSpy = vi.spyOn(journal, 'appendSteps')
    resetCounts()
    await reconciler.reconcile({ record: view, journal, logger })
    expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })
    expect(appendSpy).not.toHaveBeenCalled()
    expect(journal.cursor()).toEqual(cursorAfterSync)
    reconciler.forget(view.sessionId)
    expect(reconciler.cacheSize).toBe(0)
  }
)

it('holds ENOENT negative-lookup cooldown for 30 s before re-resolving on demand', async () => {
  let clock = TEST_NOW
  const { view, journal, logger, bucketDir, transcriptPath } =
    await fixture.setupClaudeAtRestHarness({
      sessionId: 'perf-enoent-cooldown',
      writeTranscript: false
    })
  const reconciler = createClaudeAtRestHistoryReconciler({ now: () => clock })

  resetCounts()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(reconciler.cacheSize).toBe(1)
  expect(fsCalls.readdir).toBe(0)

  await mkdir(bucketDir, { recursive: true })
  await writeClaudeRows(transcriptPath, [
    ...BASE_CLAUDE_ROWS,
    ...claudeTurn('1', 'd0', 10, 'After cooldown', 'Caught up after cooldown')
  ])
  clock += 29_999
  resetCounts()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(fsCalls).toEqual({ stat: 0, lstat: 0, readdir: 0, open: 0, readFile: 0 })

  clock += 1
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toContain('Caught up after cooldown')
})

it('aborts mid-stat and mid-read on close without writing a stale cache stamp', async () => {
  const { view, journal, logger } = await fixture.setupClaudeAtRestHarness({
    sessionId: 'perf-abort-mid-flight',
    rows: WITH_EXTERNAL_TURN
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  const initialCursor = journal.cursor()
  fsHang.open = true
  resetCounts()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const closeOnRead = new AbortController()
  const readFlight = reconciler.reconcile({
    record: view,
    journal,
    logger,
    signal: closeOnRead.signal
  })
  await vi.waitFor(() => expect(fsCalls.open).toBe(1))
  reconciler.forget(view.sessionId)
  closeOnRead.abort(new Error('session-closed-or-replaced'))
  await readFlight
  vi.useRealTimers()
  expect(reconciler.cacheSize).toBe(0)
  expect(journal.cursor()).toEqual(initialCursor)
  fsHang.open = false
  await reconciler.reconcile({ record: view, journal, logger })
  fsHang.stat = true
  resetCounts()
  const closeOnStat = new AbortController()
  const statFlight = reconciler.reconcile({
    record: view,
    journal,
    logger,
    signal: closeOnStat.signal
  })
  await vi.waitFor(() => expect(fsCalls.stat).toBe(1))
  reconciler.forget(view.sessionId)
  closeOnStat.abort(new Error('session-closed-or-replaced'))
  await expect(statFlight).rejects.toThrow('session-closed-or-replaced')
  expect(reconciler.cacheSize).toBe(0)
  expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })
})

it('caches deterministic declines against unchanged proof so reopens cost 1 stat until file changes', async () => {
  const { view, journal, logger, transcriptPath } = await fixture.setupClaudeAtRestHarness({
    sessionId: 'perf-declined-cache',
    rows: [
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'In progress'),
      claudeReply('a1', 'u1', 11, 'Partial reply', null)
    ]
  })
  const reconciler = createClaudeAtRestHistoryReconciler()

  resetCounts()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(fsCalls.open).toBe(1)

  // Unchanged declined file: 1 async stat, 0 opens/reads/parses.
  resetCounts()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })

  // Once the terminal finishes the turn, the stat changes and reconcile catches up.
  await writeClaudeRows(transcriptPath, [
    ...BASE_CLAUDE_ROWS,
    ...claudeTurn('1', 'd0', 10, 'In progress', 'Finished reply')
  ])
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await readTexts(journal)).toContain('Finished reply')
})

it('caches regressed proof after ENOENT cooldown so unchanged truncated files cost 1 stat', async () => {
  let clock = TEST_NOW
  const { view, journal, logger, transcriptPath } = await fixture.setupClaudeAtRestHarness({
    sessionId: 'perf-enoent-regressed',
    rows: WITH_EXTERNAL_TURN
  })
  const reconciler = createClaudeAtRestHistoryReconciler({ now: () => clock })
  await reconciler.reconcile({ record: view, journal, logger })

  await unlink(transcriptPath)
  await reconciler.reconcile({ record: view, journal, logger })
  clock += 30_000
  await writeClaudeRows(transcriptPath, [claudePrompt('u0', null, 0, 'Short')])
  await reconciler.reconcile({ record: view, journal, logger })

  resetCounts()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })
})
