// Perf contract: warm unchanged Claude at-rest reopen costs 1 async fs.stat() with 0 readdir,
// 0 file opens/reads, 0 SQLite writes and 0 spawns; ENOENT holds a 30 s negative cooldown;
// close/abort mid-stat or mid-read ends immediately and writes no stale cache stamp (#37263, #39805, #43833).

import type * as FsPromises from 'node:fs/promises'
import { mkdir, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AT_REST_HISTORY_NEGATIVE_COOLDOWN_MS } from '../../native-chat/agent-session-wire/host/structured-agent-session-at-rest-history-source'
import { createClaudeAtRestHistoryReconciler } from './claude-at-rest-history'
import {
  BASE_CLAUDE_ROWS,
  claudePrompt,
  claudeReply,
  claudeTurnEnded,
  cleanupClaudeAtRestHarnesses,
  messageTexts,
  readJournalItems,
  setupClaudeAtRestHarness,
  TEST_NOW
} from './claude-at-rest-history.test-fixture'

const fsCalls = vi.hoisted(() => ({ stat: 0, lstat: 0, readdir: 0, open: 0, readFile: 0 }))
const fsHang = vi.hoisted(() => ({ stat: false, open: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const counted =
    <K extends keyof typeof fsCalls>(name: K, fn: (...args: never[]) => unknown) =>
    (...args: never[]) => {
      fsCalls[name]++
      return fn(...args)
    }
  return {
    ...actual,
    stat: counted('stat', (...args: Parameters<typeof actual.stat>) =>
      fsHang.stat ? new Promise(() => {}) : actual.stat(...args)
    ),
    lstat: counted('lstat', actual.lstat),
    readdir: counted('readdir', actual.readdir),
    open: counted('open', (...args: Parameters<typeof actual.open>) =>
      fsHang.open ? new Promise(() => {}) : actual.open(...args)
    ),
    readFile: counted('readFile', actual.readFile)
  }
})

const resetCounts = () => {
  fsCalls.stat = fsCalls.lstat = fsCalls.readdir = fsCalls.open = fsCalls.readFile = 0
}

beforeEach(() => {
  resetCounts()
  fsHang.stat = false
  fsHang.open = false
})

afterEach(async () => {
  vi.useRealTimers()
  await cleanupClaudeAtRestHarnesses()
})

const WITH_EXTERNAL_TURN = [
  ...BASE_CLAUDE_ROWS,
  claudePrompt('u1', 'd0', 10, 'Terminal follow-up'),
  claudeReply('a1', 'u1', 11, 'Terminal reply'),
  claudeTurnEnded('d1', 'a1', 12)
]

it('warm unchanged reopen costs 1 async stat, 0 readdir, 0 opens/reads, and 0 SQLite writes', async () => {
  const { view, journal, logger } = await setupClaudeAtRestHarness({
    sessionId: 'perf-warm-claude',
    rows: WITH_EXTERNAL_TURN
  })
  const reconciler = createClaudeAtRestHistoryReconciler()

  await reconciler.reconcile({ record: view, journal, logger })
  expect(reconciler.cacheSize).toBe(1)

  const cursorAfterSync = journal.cursor()
  const appendSpy = vi.spyOn(journal, 'appendSteps')
  resetCounts()

  await reconciler.reconcile({ record: view, journal, logger })
  expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })
  expect(appendSpy).not.toHaveBeenCalled()
  expect(journal.cursor()).toEqual(cursorAfterSync)

  reconciler.forget(view.sessionId)
  expect(reconciler.cacheSize).toBe(0)
})

it('holds ENOENT negative-lookup cooldown for 30 s before re-resolving on demand', async () => {
  let clock = TEST_NOW
  const { view, journal, logger, bucketDir, transcriptPath } = await setupClaudeAtRestHarness({
    sessionId: 'perf-enoent-cooldown',
    writeTranscript: false
  })
  const reconciler = createClaudeAtRestHistoryReconciler({ now: () => clock })

  resetCounts()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(reconciler.cacheSize).toBe(1)
  expect(fsCalls.readdir).toBe(0)

  await mkdir(bucketDir, { recursive: true })
  await writeFile(
    transcriptPath,
    `${[
      ...BASE_CLAUDE_ROWS,
      claudePrompt('u1', 'd0', 10, 'After cooldown'),
      claudeReply('a1', 'u1', 11, 'Caught up after cooldown')
    ]
      .map((entry) => JSON.stringify(entry))
      .join('\n')}\n`
  )
  clock += AT_REST_HISTORY_NEGATIVE_COOLDOWN_MS - 1
  resetCounts()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(fsCalls).toEqual({ stat: 0, lstat: 0, readdir: 0, open: 0, readFile: 0 })

  clock += 1
  await reconciler.reconcile({ record: view, journal, logger })
  expect(messageTexts(await readJournalItems(journal))).toContain('Caught up after cooldown')
})

it('aborts mid-stat and mid-read on close without writing a stale cache stamp', async () => {
  const { view, journal, logger } = await setupClaudeAtRestHarness({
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
  expect(reconciler.cacheSize).toBe(1)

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
  const { view, journal, logger, transcriptPath } = await setupClaudeAtRestHarness({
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
  await writeFile(
    transcriptPath,
    `${[...BASE_CLAUDE_ROWS, claudePrompt('u1', 'd0', 10, 'In progress'), claudeReply('a1', 'u1', 11, 'Finished reply'), claudeTurnEnded('d1', 'a1', 12)].map((e) => JSON.stringify(e)).join('\n')}\n`
  )
  await reconciler.reconcile({ record: view, journal, logger })
  expect(messageTexts(await readJournalItems(journal))).toContain('Finished reply')
})
