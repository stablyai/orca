// Perf & safety contract: unchanged warm idle reopen costs 1 async stat with 0 opens/parses/writes/evictions,
// and uncertain/delayed/touched/rewritten/foreign/incomplete transcripts never evict a warm child (#703, #39805).

import type * as FsPromises from 'node:fs/promises'
import { mkdir, open, rename, utimes, writeFile } from 'node:fs/promises'
import { readClaudeTranscriptTail } from '../../../claude/transcripts/claude-transcript-tail'
import * as overlay from '../../../antigravity/antigravity-transcript-turn-overlay'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClaudeAtRestHistoryReconciler } from '../../../claude/transcripts/claude-at-rest-history'
import * as claudeFx from '../../../claude/transcripts/claude-at-rest-history.test-fixture'
import { createAntigravityAdvanceProof } from '../../../antigravity/antigravity-transcript-advance-proof'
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
    open: vi.fn(count('open', actual.open)),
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

it('detaches an aborted Claude open and closes the late handle', async () => {
  const { transcriptPath: filePath } = await claudeFx.setupClaudeAtRestHarness()
  const handle = await open(filePath)
  const closed = vi.spyOn(handle, 'close')
  const gate = Promise.withResolvers<typeof handle>()
  vi.mocked(open).mockReturnValueOnce(gate.promise)
  const ctrl = new AbortController()
  const tail = readClaudeTranscriptTail({
    filePath,
    leafUuid: 'd0',
    check: () => {},
    signal: ctrl.signal
  })
  ctrl.abort()
  try {
    await expect(Promise.race([tail, new Promise((r) => setImmediate(r))])).rejects.toBe(
      ctrl.signal.reason
    )
  } finally {
    gate.resolve(handle)
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
  }
})

it('charges pending step keys once across checkpoint resume until resolved', () => {
  const state = overlay.createTranscriptOverlay()
  const start = state.heapBytes
  overlay.observeTail(state, { step_index: 0 }, 'assistant')
  expect(state.tailSettled).toBe(false)
  overlay.observeTail(state, { step_index: 1, status: 'DONE' }, 'assistant')
  expect(state.tailSettled).toBe(true)
  const step = { step_index: '1'.repeat(100), status: 'RUNNING' }
  overlay.observeTail(state, step)
  expect(state.heapBytes - start).toBe(360)
  const next = overlay.createTranscriptOverlay(overlay.commitTranscriptOverlay(state))
  overlay.observeTail(next, step)
  expect(next.heapBytes).toBe(state.heapBytes)
  overlay.observeTail(next, { ...step, status: 'DONE' })
  expect(next.heapBytes).toBe(start)
})

it('Claude proveAdvance: unchanged warm reopen = 1 stat & 0 parses; rejects delayed flush, touch, rewrite, foreign branch, partial, old clock; proves real advance', async () => {
  const committedAt = claudeFx.TEST_NOW + 5_000
  const { view, journal, logger, transcriptPath } = await claudeFx.setupClaudeAtRestHarness({
    sessionId: 'claude-warm-proof',
    launchDirectory: join(process.cwd(), 'pinned repo '),
    rows: claudeFx.BASE_CLAUDE_ROWS
  })
  const reconciler = createClaudeAtRestHistoryReconciler()
  const appendSpy = vi.spyOn(journal, 'appendSteps')
  const input = { record: view, journal, logger, committedAt }
  const write = async (rows: Record<string, unknown>[], offset: number) => {
    await claudeFx.writeClaudeRows(transcriptPath, [...claudeFx.BASE_CLAUDE_ROWS, ...rows])
    const t = new Date(committedAt + offset)
    await utimes(transcriptPath, t, t)
  }
  const unchanged = async () => {
    resetCounts()
    expect(await reconciler.proveAdvance(input)).toBe(false)
    expect(fsCalls).toEqual({ stat: 1, lstat: 0, readdir: 0, open: 0, readFile: 0 })
  }
  await write([], -1000)
  resetCounts()
  expect(await reconciler.proveAdvance(input)).toBe(false)
  expect(fsCalls.open).toBe(0)
  expect(fsCalls.readdir).toBe(0)
  await unchanged()
  const future = new Date(committedAt + 10_000)
  await utimes(transcriptPath, future, future)
  await unchanged()
  await write([], 12000)
  await unchanged()
  const { claudeTurn, claudePrompt, claudeReply, claudeRow } = claudeFx
  for (const [i, suffix] of [
    [claudeRow('hook', 'd0', 7, { type: 'system', subtype: 'turn_duration' })],
    [claudePrompt('u1', 'd0', 10, 'Q'), claudeReply('a1', 'u1', 11, 'Partial', null)],
    claudeTurn('2', 'u0', 12, 'Other branch', 'Reply'),
    claudeTurn('3', 'd0', 1, 'Clock skew', 'Old reply'),
    claudeTurn('4', 'd0', 10, 'q', 'a').map((r) => ({ ...r, sessionId: 'other' }))
  ].entries()) {
    await write(suffix, 15000 + i * 1000)
    expect(await reconciler.proveAdvance(input)).toBe(false)
  }
  await createClaudeAtRestHistoryReconciler().reconcile(input)
  expect(await claudeFx.readTexts(journal)).toEqual(['Initial prompt', 'Initial reply'])
  await write(claudeTurn('5', 'd0', 20, 'Continue outside', 'Fresh terminal reply'), 35000)
  expect(await reconciler.proveAdvance({ ...input, committedAt: 0 })).toBe(false)
  expect(await reconciler.proveAdvance(input)).toBe(true)
  reconciler.forget(view.sessionId)
  expect(await reconciler.proveAdvance(input)).toBe(true)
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
  const cache = createAntigravityAdvanceProof()

  const opened = await harness.openForWrite()
  try {
    const input = { record: harness.view, journal: opened, logger: harness.logger }
    const appendSpy = vi.spyOn(opened, 'appendSteps')
    const prove = (at = committedAt) =>
      cache.proveExternalHistoryAdvance({ ...input, committedAt: at })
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

    const user = (step: number, text: string) =>
      row(step, 'USER_EXPLICIT', 'USER_INPUT', `<USER_REQUEST>${text}</USER_REQUEST>`, step + 8)
    const outside = user(2, 'Outside')
    const preamble = row(3, 'MODEL', 'PLANNER_RESPONSE', 'Checking...', 11, 'DONE', {
      tool_calls: [{ name: 'view_file' }]
    })
    const running = row(4, 'TOOL', 'RUN_COMMAND', undefined, 12, 'RUNNING')
    const answer = row(6, 'MODEL', 'PLANNER_RESPONSE', 'Done outside.', 14)
    for (const [i, rows] of [
      [...baseRows, outside, preamble, running],
      [user(0, 'Different'), baseRows[1]!, outside, answer],
      [...baseRows, '{bad-json'],
      [
        ...baseRows,
        outside,
        row(3, 'MODEL', 'PLANNER_RESPONSE', 'Checking...', 11, 'DONE', { status: undefined })
      ],
      [...baseRows, outside, running, user(5, 'Also'), answer]
    ].entries()) {
      await writeTranscript(rows, 15000 + i * 1000)
      expect(await prove()).toBe(false)
      await expectOneStatFalse()
    }
    const fallback = join(logs, 'transcript.jsonl')
    await writeTranscript([...baseRows, outside], 24001)
    await rename(transcript, fallback)
    const pending = prove()
    cache.forgetAtRestHistory('unrelated')
    expect(await pending).toBe(false)
    resetCounts()
    await prove()
    expect(fsCalls.open).toBe(0)
    vi.setSystemTime(Date.now() + 30000)
    resetCounts()
    await prove()
    expect(fsCalls.open).toBe(0)
    expect(fsCalls.readdir).toBeGreaterThan(0)

    const done = row(4, 'TOOL', 'RUN_COMMAND', undefined, 12)
    await writeTranscript([...baseRows, outside, preamble, running, done, answer], 25000)
    vi.setSystemTime(Date.now() + 30000)
    expect(await prove(0)).toBe(false)
    expect(await prove()).toBe(true)
    cache.forgetAtRestHistory(sessionId)
    expect(await prove()).toBe(true)
    expect(appendSpy).not.toHaveBeenCalled()
    await reconcileAntigravityTranscriptHistory(input)
    expect(appendSpy).toHaveBeenCalled()
  } finally {
    await opened.close()
  }
})
