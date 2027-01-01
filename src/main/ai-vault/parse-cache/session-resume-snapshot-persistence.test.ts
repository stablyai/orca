import { appendFileSync } from 'node:fs'
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { trackAiVaultScanProgress } from '../scan-lifecycle/ai-vault-scan-progress'
import { readAiVaultSessionTitlesFromFiles } from '../session-titles/session-title-file-reader'
import { writeJsonlFile } from '../scanner-fixtures/session-scanner-test-fixtures'
import {
  createResumeHarness,
  jsonl,
  rolloutTurn,
  type ResumeHarness
} from '../scanner-fixtures/session-resume-point-fixtures'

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

it('resumes a grown Claude transcript after a scanner restart with the same session (#39227)', async () => {
  const sessionId = '0f2c0000-1111-4222-8333-444444444444'
  const transcript = join(harness.root, 'claude-projects', '-repo-app', `${sessionId}.jsonl`)
  const record = (second: number, fields: Record<string, unknown>) => ({
    sessionId,
    timestamp: `2026-12-08T10:00:${String(second).padStart(2, '0')}.000Z`,
    cwd: '/repo/app',
    ...fields
  })
  // One response spans the restart, so its usage must not be counted twice.
  const response = (second: number, text: string, outputTokens: number) =>
    record(second, {
      type: 'assistant',
      requestId: 'req-1',
      message: {
        id: 'msg-1',
        role: 'assistant',
        model: 'claude-opus',
        content: [{ type: 'text', text }],
        usage: { input_tokens: 100, output_tokens: outputTokens }
      }
    })
  await writeJsonlFile(transcript, [
    record(0, { type: 'user', message: { role: 'user', content: 'fix the login bug' } }),
    record(1, { type: 'attachment', attachment: 'x'.repeat(1024 * 1024) }),
    record(2, { type: 'ai-title', aiTitle: 'Login fix' }),
    {
      type: 'derived-from',
      v: 1,
      sessionId,
      sessions: [
        { type: 'claude_code_session', id: 'source', via: 'fork' },
        { type: 'claude_code_session', id: 'source', via: 'launch' }
      ]
    },
    response(3, 'first block', 5)
  ])
  await harness.scan()
  const appended = jsonl([
    response(4, 'second block', 20),
    record(5, { type: 'user', message: { role: 'user', content: 'now add a check' } })
  ])
  await appendFile(transcript, appended)
  await harness.restart()

  const { result, stats } = await harness.scan()
  expect(stats).toMatchObject({
    fullParses: 0,
    incremental: 1,
    bytesRead: Buffer.byteLength(appended)
  })
  expect(result.sessions.find((session) => session.agent === 'claude')).toMatchObject({
    sessionId,
    title: 'Login fix',
    forkedTranscript: true,
    cwd: '/repo/app',
    messageCount: 4,
    totalTokens: 120
  })
})

it('leaves an append during a title read for the next snapshot (#91920)', async () => {
  const sessionId = '0f2c0000-1111-4222-8333-444444444444'
  const transcriptPath = join(harness.root, 'claude-projects', '-repo-app', `${sessionId}.jsonl`)
  const request = { agent: 'claude' as const, sessionId, transcriptPath }
  const title = (customTitle: string) => ({ type: 'custom-title', sessionId, customTitle })
  const attachment = 'x'.repeat(1024 * 1024)
  await writeJsonlFile(transcriptPath, [
    { type: 'user', sessionId, cwd: '/repo/app', message: { role: 'user', content: 'Question' } },
    title('Original'),
    { type: 'attachment', sessionId, attachment }
  ])

  // Grow the file on the first chunk, before the reader reaches the original end.
  const { signal } = new AbortController()
  const stop = trackAiVaultScanProgress(signal, (work) => {
    stop()
    if (work.contentBytesRead < attachment.length) {
      appendFileSync(transcriptPath, jsonl([title('Updated')]))
    }
  })
  try {
    const first = await readAiVaultSessionTitlesFromFiles([request], { signal })
    expect(first.titles[0]?.title).toBe('Original')
  } finally {
    stop()
  }
  await harness.restart()
  const next = await readAiVaultSessionTitlesFromFiles([request])
  expect(next.titles[0]?.title).toBe('Updated')
})
