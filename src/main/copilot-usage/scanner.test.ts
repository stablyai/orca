import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as JsonlLineOffsets from '../usage/source-input/jsonl/jsonl-line-offsets'
import { visitJsonlLinesFromOffset } from '../usage/source-input/jsonl/jsonl-line-offsets'
import { scanCopilotUsageFiles } from './scanner'

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, stat: vi.fn(actual.stat) }
})

vi.mock('../usage/source-input/jsonl/jsonl-line-offsets', async (importOriginal) => {
  const actual = await importOriginal<typeof JsonlLineOffsets>()
  return { ...actual, visitJsonlLinesFromOffset: vi.fn(actual.visitJsonlLinesFromOffset) }
})

let sessionStateDir: string

beforeEach(async () => {
  sessionStateDir = await mkdtemp(join(tmpdir(), 'copilot-usage-scan-'))
})

afterEach(async () => {
  await rm(sessionStateDir, { recursive: true, force: true })
})

// Local wall-clock times, so the scanner's local-day grouping lands on the literal day in any timezone.
function at(day: string, time: string): string {
  const [year, month, date] = day.split('-').map(Number)
  const [hours, minutes, seconds] = time.split(':').map(Number)
  return new Date(year, month - 1, date, hours, minutes, seconds).toISOString()
}

function line(type: string, timestamp: string, data: Record<string, unknown>, extra = {}): string {
  return JSON.stringify({ type, timestamp, data, ...extra })
}

function usageRecord(timestamp: string, usageId: string, usage: Record<string, unknown>): string {
  return line('session.usage_record', timestamp, { usage: { ...usage, accounting: { usageId } } })
}

function shutdown(
  timestamp: string,
  metrics: Record<string, [number, number]>,
  cumulative: boolean
) {
  const modelMetrics = Object.fromEntries(
    Object.entries(metrics).map(([model, [inputTokens, outputTokens]]) => [
      model,
      { usage: { inputTokens, outputTokens } }
    ])
  )
  return line('session.shutdown', timestamp, {
    modelMetrics,
    ...(cumulative ? { accountingSnapshot: {} } : {})
  })
}

async function scanDaily() {
  const result = await scanCopilotUsageFiles([], [], undefined, sessionStateDir)
  const daily = result.dailyAggregates
    .map((row) => ({
      day: row.day,
      model: row.model,
      projectKey: row.projectKey,
      projectLabel: row.projectLabel,
      events: row.eventCount,
      input: row.inputTokens,
      cached: row.cachedInputTokens,
      output: row.outputTokens,
      reasoning: row.reasoningOutputTokens,
      total: row.totalTokens
    }))
    .sort((a, b) => `${a.day}${a.model}`.localeCompare(`${b.day}${b.model}`))
  const sessions = result.sessions.map((session) => ({
    sessionId: session.sessionId,
    events: session.eventCount,
    total: session.totalTokens
  }))
  return { daily, sessions }
}

it('counts each per-call usage record once and ignores shutdown totals and damaged lines', async () => {
  const dir = join(sessionStateDir, 'folder-name-differs')
  await mkdir(dir)
  await writeFile(
    join(dir, 'events.jsonl'),
    [
      line('session.start', at('2026-03-02', '11:59:00'), {
        sessionId: 'session-calls',
        context: { cwd: '/work/demo-app' }
      }),
      line('session.model_change', at('2026-03-02', '11:59:30'), { newModel: 'model-a' }),
      line('user.message', at('2026-03-02', '11:59:40'), { content: 'prompt text is not read' }),
      usageRecord(at('2026-03-02', '12:00:00'), 'call-1', {
        model: 'model-a',
        inputTokens: 1000,
        cacheReadTokens: 400,
        cacheWriteTokens: 100,
        outputTokens: 200,
        reasoningTokens: 50
      }),
      // A resumed session can repeat an earlier call's record.
      usageRecord(at('2026-03-02', '12:00:00'), 'call-1', {
        model: 'model-a',
        inputTokens: 1000,
        outputTokens: 200
      }),
      usageRecord(at('2026-03-02', '12:05:00'), 'call-2', {
        model: 'model-b',
        inputTokens: 300,
        outputTokens: 30
      }),
      '{"type":"session.usage_record","data":{"usage":',
      // No model on the record: the session's current model stands in. Subsets clamp to totals.
      usageRecord(at('2026-03-03', '12:00:00'), 'call-3', {
        inputTokens: 500,
        cacheReadTokens: 600,
        outputTokens: 100,
        reasoningTokens: 150
      }),
      shutdown(at('2026-03-03', '12:30:00'), { 'model-a': [99_999, 9_999] }, true),
      '{"type":"session.usage_record","timestamp":"2026-03-03T13:00:00.000Z","data":{"usage":{"inputTokens":7'
    ].join('\n')
  )

  const { daily, sessions } = await scanDaily()

  const project = { projectKey: 'cwd:/work/demo-app', projectLabel: 'work/demo-app' }
  expect(daily).toEqual([
    {
      day: '2026-03-02',
      model: 'model-a',
      ...project,
      events: 1,
      input: 1000,
      cached: 400,
      output: 200,
      reasoning: 50,
      total: 1200
    },
    {
      day: '2026-03-02',
      model: 'model-b',
      ...project,
      events: 1,
      input: 300,
      cached: 0,
      output: 30,
      reasoning: 0,
      total: 330
    },
    {
      day: '2026-03-03',
      model: 'model-a',
      ...project,
      events: 1,
      input: 500,
      cached: 500,
      output: 100,
      reasoning: 100,
      total: 600
    }
  ])
  expect(sessions).toEqual([{ sessionId: 'session-calls', events: 3, total: 2130 }])
})

it('dates shutdown-only usage per run, counting only the growth of cumulative totals', async () => {
  // Early CLIs wrote <id>.jsonl directly in session-state and no per-call records.
  await writeFile(
    join(sessionStateDir, 'session-legacy.jsonl'),
    [
      shutdown(at('2026-03-04', '12:00:00'), { 'model-a': [900, 60] }, false),
      shutdown(at('2026-03-05', '12:00:00'), { 'model-a': [1000, 10] }, true),
      shutdown(
        at('2026-03-06', '12:00:00'),
        { 'model-a': [1000, 10], 'model-b': [2000, 20] },
        true
      ),
      // A subagent's shutdown repeats usage its parent session reports.
      line(
        'session.shutdown',
        at('2026-03-06', '12:10:00'),
        { modelMetrics: { 'model-c': { usage: { inputTokens: 5000, outputTokens: 50 } } } },
        { agentId: 'subagent-1' }
      ),
      ''
    ].join('\n')
  )

  const { daily, sessions } = await scanDaily()

  const unscoped = { projectKey: 'unscoped', projectLabel: expect.any(String) }
  expect(daily).toEqual([
    {
      day: '2026-03-04',
      model: 'model-a',
      ...unscoped,
      events: 1,
      input: 900,
      cached: 0,
      output: 60,
      reasoning: 0,
      total: 960
    },
    {
      day: '2026-03-05',
      model: 'model-a',
      ...unscoped,
      events: 1,
      input: 1000,
      cached: 0,
      output: 10,
      reasoning: 0,
      total: 1010
    },
    {
      day: '2026-03-06',
      model: 'model-b',
      ...unscoped,
      events: 1,
      input: 2000,
      cached: 0,
      output: 20,
      reasoning: 0,
      total: 2020
    }
  ])
  expect(sessions).toEqual([{ sessionId: 'session-legacy', events: 3, total: 3990 }])
})

it('keeps an older-CLI run when the session is resumed on a CLI that writes per-call records', async () => {
  const dir = join(sessionStateDir, 'session-upgraded')
  await mkdir(dir)
  await writeFile(
    join(dir, 'events.jsonl'),
    [
      shutdown(at('2026-03-07', '12:00:00'), { 'model-a': [900, 60] }, false),
      line('session.resume', at('2026-03-08', '11:00:00'), {}),
      usageRecord(at('2026-03-08', '12:00:00'), 'call-1', {
        model: 'model-b',
        inputTokens: 300,
        outputTokens: 30
      }),
      // The newer CLI's own shutdown restores the earlier run's totals; its calls are already counted.
      shutdown(at('2026-03-08', '12:30:00'), { 'model-a': [900, 60], 'model-b': [300, 30] }, true),
      ''
    ].join('\n')
  )

  const { daily, sessions } = await scanDaily()

  const unscoped = { projectKey: 'unscoped', projectLabel: expect.any(String) }
  expect(daily).toEqual([
    {
      day: '2026-03-07',
      model: 'model-a',
      ...unscoped,
      events: 1,
      input: 900,
      cached: 0,
      output: 60,
      reasoning: 0,
      total: 960
    },
    {
      day: '2026-03-08',
      model: 'model-b',
      ...unscoped,
      events: 1,
      input: 300,
      cached: 0,
      output: 30,
      reasoning: 0,
      total: 330
    }
  ])
  expect(sessions).toEqual([{ sessionId: 'session-upgraded', events: 2, total: 1290 }])
})

it('keeps each model cumulative baseline when one snapshot leaves it out', async () => {
  await writeFile(
    join(sessionStateDir, 'session-gap.jsonl'),
    [
      shutdown(at('2026-03-09', '12:00:00'), { 'model-a': [1000, 10] }, true),
      shutdown(at('2026-03-10', '12:00:00'), { 'model-b': [500, 5] }, true),
      shutdown(at('2026-03-11', '12:00:00'), { 'model-a': [1500, 15], 'model-b': [500, 5] }, true),
      ''
    ].join('\n')
  )

  const { daily } = await scanDaily()

  const unscoped = { projectKey: 'unscoped', projectLabel: expect.any(String) }
  expect(daily).toEqual([
    {
      day: '2026-03-09',
      model: 'model-a',
      ...unscoped,
      events: 1,
      input: 1000,
      cached: 0,
      output: 10,
      reasoning: 0,
      total: 1010
    },
    {
      day: '2026-03-10',
      model: 'model-b',
      ...unscoped,
      events: 1,
      input: 500,
      cached: 0,
      output: 5,
      reasoning: 0,
      total: 505
    },
    {
      day: '2026-03-11',
      model: 'model-a',
      ...unscoped,
      events: 1,
      input: 500,
      cached: 0,
      output: 5,
      reasoning: 0,
      total: 505
    }
  ])
})

it('keeps counted usage while its log is unreadable and drops it once the log is gone', async () => {
  const path = join(sessionStateDir, 'session-locked.jsonl')
  await writeFile(
    path,
    `${shutdown(at('2026-03-12', '12:00:00'), { 'model-a': [100, 10] }, false)}\n`
  )
  const first = await scanCopilotUsageFiles([], [], undefined, sessionStateDir)
  expect(first.sessions.map((session) => session.totalTokens)).toEqual([110])

  vi.mocked(stat).mockRejectedValueOnce(errnoError('EACCES'))
  await expect(
    scanCopilotUsageFiles([], first.processedFiles, undefined, sessionStateDir)
  ).rejects.toMatchObject({ code: 'EACCES' })

  vi.mocked(visitJsonlLinesFromOffset).mockRejectedValueOnce(errnoError('EIO'))
  await writeFile(
    path,
    `${shutdown(at('2026-03-12', '12:00:00'), { 'model-a': [200, 20] }, false)}\n`
  )
  await expect(
    scanCopilotUsageFiles([], first.processedFiles, undefined, sessionStateDir)
  ).rejects.toMatchObject({ code: 'EIO' })

  await rm(path)
  const gone = await scanCopilotUsageFiles([], first.processedFiles, undefined, sessionStateDir)
  expect(gone.processedFiles).toEqual([])
})
