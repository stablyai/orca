// Perf & safety contract: unchanged warm idle reopen costs 1 async stat with 0 opens/parses/writes/evictions,
// and uncertain/delayed/touched/rewritten/foreign/incomplete transcripts never evict a warm child (#703, #39805).

import type * as FsPromises from 'node:fs/promises'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClaudeAtRestHistoryReconciler } from '../../../claude/transcripts/claude-at-rest-history'
import * as claudeFx from '../../../claude/transcripts/claude-at-rest-history.test-fixture'
import {
  forgetAntigravityAdvanceProof,
  proveAntigravityExternalHistoryAdvance
} from '../../../antigravity/antigravity-transcript-advance-proof'
import { reconcileAntigravityTranscriptHistory } from '../../../antigravity/antigravity-transcript-reconcile'
import { forgetReconcileCacheEntry } from '../../../antigravity/antigravity-transcript-reconcile-cache'
import * as agyFx from '../../../antigravity/antigravity-transcript-reconcile.test-fixture'
import { antigravitySessionSlotDir } from '../../../antigravity/antigravity-session-store'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'

const fsCalls = vi.hoisted(() => ({ stat: 0, lstat: 0, readdir: 0, open: 0, readFile: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const count =
    <K extends keyof typeof fsCalls>(k: K, fn: (...a: never[]) => unknown) =>
    (...a: never[]) => (fsCalls[k]++, fn(...a))
  return {
    ...actual,
    stat: count('stat', actual.stat),
    lstat: count('lstat', actual.lstat),
    readdir: count('readdir', actual.readdir),
    open: count('open', actual.open),
    readFile: count('readFile', actual.readFile)
  }
})

const resetCounts = () => {
  fsCalls.stat = fsCalls.lstat = fsCalls.readdir = fsCalls.open = fsCalls.readFile = 0
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: claudeFx.TEST_NOW })
  resetCounts()
})
afterEach(async () => {
  vi.useRealTimers()
  await claudeFx.cleanupClaudeAtRestHarnesses()
  await agyFx.cleanupAntigravityReconcileHarnesses()
})

it('Claude proveAdvance: unchanged warm reopen = 1 stat & 0 parses; rejects delayed flush, touch, rewrite, foreign branch, partial, old clock; proves real advance', async () => {
  const committedAt = claudeFx.TEST_NOW + 5_000
  const { view, journal, logger, transcriptPath } = await claudeFx.setupClaudeAtRestHarness({
    sessionId: 'claude-warm-proof',
    launchDirectory: join(process.cwd(), 'pinned repo '),
    rows: claudeFx.BASE_CLAUDE_ROWS
  })
  const oldMtime = new Date(committedAt - 1_000)
  await utimes(transcriptPath, oldMtime, oldMtime)
  const reconciler = createClaudeAtRestHistoryReconciler()
  const appendSpy = vi.spyOn(journal, 'appendSteps')

  // 1st check with mtime <= committedAt: 0 opens/parses, caches clean baseline.
  resetCounts()
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(false)
  expect(fsCalls.open).toBe(0)
  expect(fsCalls.readdir).toBe(0)

  // 2nd unchanged warm reopen: strictly 1 async stat, 0 lstat/readdir/open/readFile/SQLite writes.
  resetCounts()
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(false)
  expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })
  expect(appendSpy).not.toHaveBeenCalled()

  // Metadata touch & same-size rewrite (mtime > committedAt, same size): 1 stat, 0 opens/parses.
  const future = new Date(committedAt + 10_000)
  await utimes(transcriptPath, future, future)
  resetCounts()
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(false)
  expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })
  await claudeFx.writeClaudeRows(transcriptPath, claudeFx.BASE_CLAUDE_ROWS)
  await utimes(transcriptPath, new Date(committedAt + 12_000), new Date(committedAt + 12_000))
  resetCounts()
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(false)
  expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })

  // Own delayed flush (only system metadata row after leafUuid): keeps child and caches clean.
  await claudeFx.writeClaudeRows(transcriptPath, [
    ...claudeFx.BASE_CLAUDE_ROWS,
    claudeFx.claudeRow('hook-1', 'd0', 7, {
      type: 'system',
      subtype: 'turn_duration',
      durationMs: 20
    })
  ])
  await utimes(transcriptPath, new Date(committedAt + 15_000), new Date(committedAt + 15_000))
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(false)

  // In-progress external turn (partial reply without end_turn): rejected.
  await claudeFx.writeClaudeRows(transcriptPath, [
    ...claudeFx.BASE_CLAUDE_ROWS,
    claudeFx.claudePrompt('u1', 'd0', 10, 'Terminal Q'),
    claudeFx.claudeReply('a1', 'u1', 11, 'Partial...', null)
  ])
  await utimes(transcriptPath, new Date(committedAt + 20_000), new Date(committedAt + 20_000))
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(false)

  // Foreign branch (parent skips leafUuid -> rewound): rejected.
  await claudeFx.writeClaudeRows(transcriptPath, [
    ...claudeFx.BASE_CLAUDE_ROWS,
    ...claudeFx.claudeTurn('2', 'u0', 12, 'Other branch', 'Branch reply')
  ])
  await utimes(transcriptPath, new Date(committedAt + 25_000), new Date(committedAt + 25_000))
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(false)

  // Uncertain clock (external turn timestamp <= committedAt): rejected.
  await claudeFx.writeClaudeRows(transcriptPath, [
    ...claudeFx.BASE_CLAUDE_ROWS,
    ...claudeFx.claudeTurn('3', 'd0', 1, 'Clock skew', 'Older timestamp reply')
  ])
  await utimes(transcriptPath, new Date(committedAt + 30_000), new Date(committedAt + 30_000))
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(false)
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt: 0 })).toBe(
    false
  )

  // Proven completed external turn strictly newer than committedAt: returns true (read-only), then reconcile imports it.
  await claudeFx.writeClaudeRows(transcriptPath, [
    ...claudeFx.BASE_CLAUDE_ROWS,
    ...claudeFx.claudeTurn('4', 'd0', 20, 'Continue outside', 'Fresh terminal reply')
  ])
  await utimes(transcriptPath, new Date(committedAt + 35_000), new Date(committedAt + 35_000))
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(true)
  reconciler.forget(view.sessionId)
  expect(await reconciler.proveAdvance({ record: view, journal, logger, committedAt })).toBe(true)
  expect(appendSpy).not.toHaveBeenCalled()
  await reconciler.reconcile({ record: view, journal, logger })
  expect(await claudeFx.readTexts(journal)).toContain('Fresh terminal reply')
})

it('Antigravity proveAdvance: unchanged warm reopen = 1 stat & 0 parses; rejects touch, delayed flush, incomplete, foreign, old clock; proves real advance', async () => {
  const sessionId = 'agy-warm-proof'
  const committedAt = agyFx.TEST_NOW + 5_000
  const harness = await agyFx.setupAntigravityReconcileHarness(sessionId)
  const live = await harness.openForWrite()
  await agyFx.seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-1',
    prompt: 'Inspect layout',
    reply: 'Looks clean.',
    turnIndex: 1
  })
  await live.close()
  const logs = join(
    antigravitySessionSlotDir(getProfileUserDataPath(), sessionId),
    'brain',
    agyFx.TEST_PROVIDER_SESSION_ID,
    '.system_generated',
    'logs'
  )
  await mkdir(logs, { recursive: true })
  const transcript = join(logs, 'transcript_full.jsonl')
  const row = (
    step: number,
    source: string,
    type: string,
    content: string | undefined,
    sec: number,
    status = 'DONE',
    extra: Record<string, unknown> = {}
  ) =>
    JSON.stringify({
      step_index: step,
      source,
      type,
      status,
      created_at: new Date(agyFx.TEST_NOW + sec * 1000).toISOString(),
      ...(content !== undefined ? { content } : {}),
      ...extra
    })
  const baseRows = [
    row(0, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Inspect layout</USER_REQUEST>', 1),
    row(1, 'MODEL', 'PLANNER_RESPONSE', 'Looks clean.', 2)
  ]
  const writeTranscript = async (rows: string[], mtimeOffsetMs: number) => {
    await writeFile(transcript, `${rows.join('\n')}\n`)
    const t = new Date(committedAt + mtimeOffsetMs)
    await utimes(transcript, t, t)
  }
  await writeTranscript(baseRows, -1_000)
  forgetReconcileCacheEntry(sessionId)
  forgetAntigravityAdvanceProof(sessionId)

  const opened = await harness.openForWrite()
  try {
    const view = harness.view
    const appendSpy = vi.spyOn(opened, 'appendSteps')
    const prove = (at = committedAt) =>
      proveAntigravityExternalHistoryAdvance({
        record: view,
        journal: opened,
        logger: harness.logger,
        committedAt: at
      })
    const expectOneStatFalse = async () => {
      resetCounts()
      expect(await prove()).toBe(false)
      expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })
    }

    // 1st check with mtime <= committedAt: 0 opens/parses, caches clean warm proof (never poisons reconcile cache).
    resetCounts()
    expect(await prove()).toBe(false)
    expect(fsCalls.open).toBe(0)
    await expectOneStatFalse()
    expect(appendSpy).not.toHaveBeenCalled()

    // Metadata touch (mtime bumped, same size): 1 stat, 0 opens/parses.
    await utimes(transcript, new Date(committedAt + 10_000), new Date(committedAt + 10_000))
    await expectOneStatFalse()

    // In-progress external tool loop (DONE preamble with tool_calls + RUNNING tool step): rejected, repeat = 1 stat.
    await writeTranscript(
      [
        ...baseRows,
        row(2, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Outside</USER_REQUEST>', 10),
        row(3, 'MODEL', 'PLANNER_RESPONSE', 'Checking files...', 11, 'DONE', {
          tool_calls: [{ name: 'view_file' }]
        }),
        row(4, 'TOOL', 'RUN_COMMAND', undefined, 12, 'RUNNING')
      ],
      15_000
    )
    expect(await prove()).toBe(false)
    await expectOneStatFalse()

    // Foreign/diverged prompt & malformed line: rejected, repeat = 1 stat.
    await writeTranscript(
      [
        row(0, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Different prompt</USER_REQUEST>', 1),
        row(1, 'MODEL', 'PLANNER_RESPONSE', 'Different reply.', 2),
        row(2, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Outside</USER_REQUEST>', 10),
        row(3, 'MODEL', 'PLANNER_RESPONSE', 'Done outside.', 11)
      ],
      20_000
    )
    expect(await prove()).toBe(false)
    await expectOneStatFalse()

    await writeTranscript([...baseRows, '{bad-json'], 22_000)
    expect(await prove()).toBe(false)
    await expectOneStatFalse()

    // Completed external turn after tool step resolves DONE + final text reply > committedAt: proven true (0 writes),
    // and warm proof never poisoned at-rest reconcile.
    await writeTranscript(
      [
        ...baseRows,
        row(2, 'USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>Outside</USER_REQUEST>', 10),
        row(3, 'MODEL', 'PLANNER_RESPONSE', 'Checking files...', 11, 'DONE', {
          tool_calls: [{ name: 'view_file' }]
        }),
        row(4, 'TOOL', 'RUN_COMMAND', undefined, 12, 'DONE'),
        row(5, 'MODEL', 'PLANNER_RESPONSE', 'Done outside.', 13, 'DONE')
      ],
      25_000
    )
    expect(await prove(0)).toBe(false)
    expect(await prove()).toBe(true)
    forgetAntigravityAdvanceProof(sessionId)
    expect(await prove()).toBe(true)
    expect(appendSpy).not.toHaveBeenCalled()
    await reconcileAntigravityTranscriptHistory({
      record: view,
      journal: opened,
      logger: harness.logger
    })
    expect(appendSpy).toHaveBeenCalled()
  } finally {
    await opened.close()
  }
})
