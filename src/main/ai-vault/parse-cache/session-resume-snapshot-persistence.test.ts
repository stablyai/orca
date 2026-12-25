import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  createResumeHarness,
  jsonl,
  rolloutTurn,
  type ResumeHarness
} from '../scanner-fixtures/session-resume-point-fixtures'
import { withSessionParseCacheDatabase } from './session-parse-cache-persistence'
import { setResumePointMinBytesForTests } from './session-resume-points'
import {
  getSessionParseCacheEntry,
  invalidateSessionParseCacheEntry
} from './session-parse-cache-store'
import { requestWholeTranscriptRead } from '../transcripts/session-transcript-reader'
import { MAX_SESSION_TRANSCRIPT_RECORD_BYTES } from '../transcripts/session-transcript-record-budget'

let harness: ResumeHarness

beforeEach(async () => {
  harness = await createResumeHarness()
})

afterEach(async () => {
  await harness.dispose()
})

// Proves the persisted fold is in use, so the re-read assertions below cannot pass by default.
async function appendAndExpectResume(index: number): Promise<void> {
  await appendFile(harness.transcript, jsonl(rolloutTurn(index)))
  await harness.restart()
  expect((await harness.scan()).stats).toMatchObject({ fullParses: 0, incremental: 1 })
}

function rewriteResumePoints(snapshot: (current: string) => string): number {
  return withSessionParseCacheDatabase((db) => {
    const rows = db.prepare('SELECT path, snapshot FROM resume_points').all()
    for (const row of rows) {
      db.prepare('UPDATE resume_points SET snapshot = ? WHERE path = ?').run(
        snapshot(String(row.snapshot)),
        row.path
      )
    }
    return rows.length
  }, 0)
}

it('resumes a grown Codex rollout after a scanner restart instead of re-reading it (#60825)', async () => {
  await harness.scan()
  const appended = jsonl([...rolloutTurn(20), ...rolloutTurn(21)])
  await appendFile(harness.transcript, appended)
  await harness.restart()

  const resumed = await harness.scan()
  expect(resumed.stats).toMatchObject({
    fullParses: 0,
    incremental: 1,
    bytesRead: Buffer.byteLength(appended)
  })

  // A cold cache parses the same bytes from zero; the resumed fold must match it exactly.
  const freshCache = await mkdtemp(join(tmpdir(), 'orca-resume-point-fresh-'))
  try {
    await harness.restart(freshCache)
    const full = await harness.scan()
    expect(full.stats).toMatchObject({ fullParses: 1 })
    expect(resumed.result.sessions).toEqual(full.result.sessions)
    expect(resumed.result.sessions[0]).toMatchObject({ messageCount: 22, totalTokens: 231 })
  } finally {
    await rm(freshCache, { recursive: true, force: true })
  }
})

it('re-reads a rollout whose leading bytes changed while the scanner was down', async () => {
  await harness.scan()
  await appendAndExpectResume(20)
  const original = await readFile(harness.transcript, 'utf8')
  // Same length up to the old offset, so only the head window can tell.
  await writeFile(
    harness.transcript,
    original.replace('/repo/app', '/repo/zzz') + jsonl(rolloutTurn(21))
  )
  await harness.restart()

  const { result, stats } = await harness.scan()
  expect(stats).toMatchObject({ fullParses: 1, incremental: 0 })
  expect(result.sessions[0]?.cwd).toBe('/repo/zzz')
})

it('re-reads a rollout whose bytes just before the saved offset changed', async () => {
  await harness.scan()
  await appendAndExpectResume(20)
  const original = await readFile(harness.transcript, 'utf8')
  // The last saved line, same length: the head window and the newline at the offset both still match.
  await writeFile(
    harness.transcript,
    original.replace('"total_tokens":220', '"total_tokens":999') + jsonl(rolloutTurn(21))
  )
  await harness.restart()

  expect((await harness.scan()).stats).toMatchObject({ fullParses: 1, incremental: 0 })
})

it('keeps resuming across successive restarts as the rollout keeps growing', async () => {
  await harness.scan()
  for (const index of [20, 21, 22]) {
    await appendAndExpectResume(index)
  }
})

it('re-reads a rollout that was truncated while the scanner was down', async () => {
  await harness.scan()
  await appendAndExpectResume(20)
  const original = await readFile(harness.transcript, 'utf8')
  await writeFile(harness.transcript, `${original.split('\n').slice(0, 7).join('\n')}\n`)
  await harness.restart()

  const { result, stats } = await harness.scan()
  expect(stats).toMatchObject({ fullParses: 1, incremental: 0 })
  expect(result.sessions[0]?.messageCount).toBe(2)
})

it.each([
  ['unparseable JSON', () => '{not json'],
  ['a fold of the wrong shape', (current: string) => current.replace(/"v":(\d+)/, '"v":"$1"')]
])('falls back to one full read when a resume point holds %s', async (_label, corrupt) => {
  await harness.scan()
  await appendFile(harness.transcript, jsonl(rolloutTurn(20)))
  await harness.restart()
  expect(rewriteResumePoints(corrupt)).toBe(1)

  const { result, stats } = await harness.scan()
  expect(stats).toMatchObject({ fullParses: 1, incremental: 0 })
  expect(result.sessions[0]).toMatchObject({ messageCount: 21, totalTokens: 220 })
  // The full read writes a sound resume point again.
  await appendAndExpectResume(21)
})

it('keeps no resume point for rollouts below the size threshold', async () => {
  setResumePointMinBytesForTests(64 * 1024 * 1024)
  await harness.scan()
  await appendFile(harness.transcript, jsonl(rolloutTurn(20)))
  await harness.restart()

  expect(rewriteResumePoints((current) => current)).toBe(0)
  expect((await harness.scan()).stats).toMatchObject({ fullParses: 1, incremental: 0 })
})

it('honors a whole-read request after a restored resume instead of resuming the saved fold', async () => {
  await harness.scan()
  await appendAndExpectResume(20)
  // The search index asks for this when its cursor lags the fold.
  requestWholeTranscriptRead(harness.transcript)

  expect((await harness.scan()).stats).toMatchObject({ fullParses: 1, incremental: 0 })
})

it('drops the saved resume point when the scanner invalidates the transcript', async () => {
  await harness.scan()
  await appendAndExpectResume(20)
  invalidateSessionParseCacheEntry(harness.transcript)

  expect(rewriteResumePoints((current) => current)).toBe(0)
  expect((await harness.scan()).stats).toMatchObject({ fullParses: 1, incremental: 0 })
})

it('keeps the skipped oversized records of a restored fold', async () => {
  const oversized = {
    timestamp: '2026-12-08T10:30:00.000Z',
    type: 'response_item',
    payload: {
      type: 'message',
      role: 'user',
      content: 'x'.repeat(MAX_SESSION_TRANSCRIPT_RECORD_BYTES)
    }
  }
  await appendFile(harness.transcript, jsonl([oversized]))
  await harness.scan()
  await appendAndExpectResume(20)

  expect(getSessionParseCacheEntry(harness.transcript)?.resume?.skippedRecords).toHaveLength(1)
})
