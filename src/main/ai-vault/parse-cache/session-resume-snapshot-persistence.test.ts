import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { setActiveSink } from '../../observability/tracer'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../scanner-fixtures/session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../session-scanner'
import {
  flushSessionParseCachePersist,
  initSessionParseCachePersistence,
  resetSessionParseCachePersistenceForTests
} from './session-parse-cache-persistence'
import { resetSessionParseCacheForTests } from './session-parse-cache-store'

const SESSION_ID = '019f0000-1111-7222-8333-444444444444'
const BIG_OUTPUT = 'tool output '.repeat(20_000)

let root: string
let roots: ReturnType<typeof isolatedScanRoots>
let transcript: string
let spans: Record<string, unknown>[]

function record(index: number): unknown[] {
  return [
    {
      timestamp: `2026-12-08T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: `question ${index}` }
    },
    {
      timestamp: `2026-12-08T10:${String(index % 60).padStart(2, '0')}:01.000Z`,
      type: 'response_item',
      payload: { type: 'custom_tool_call_output', call_id: `call-${index}`, output: BIG_OUTPUT }
    },
    {
      timestamp: `2026-12-08T10:${String(index % 60).padStart(2, '0')}:02.000Z`,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: index * 10,
            output_tokens: index,
            total_tokens: index * 11
          }
        }
      }
    }
  ]
}

function lines(records: unknown[]): string {
  return records.map((value) => `${JSON.stringify(value)}\n`).join('')
}

async function scan() {
  spans.length = 0
  const result = await scanAiVaultSessions({ ...roots, unlimited: true })
  const scanSpan = spans.find((span) => span.name === 'aiVault.scan')
  return { result, stats: isRecord(scanSpan?.attributes) ? scanSpan.attributes : {} }
}

// A scanner child exits on idle and its successor starts with only what SQLite kept.
async function restartScanner(cacheDir = root): Promise<void> {
  await flushSessionParseCachePersist()
  resetSessionParseCachePersistenceForTests()
  resetSessionParseCacheForTests()
  initSessionParseCachePersistence({
    filePath: join(cacheDir, 'session-parse-cache.json'),
    appVersion: 'test'
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-resume-snapshot-'))
  roots = isolatedScanRoots(root)
  transcript = join(
    roots.codexSessionsDir,
    '2026',
    '12',
    '08',
    `rollout-2026-12-08T10-00-00-${SESSION_ID}.jsonl`
  )
  spans = []
  setActiveSink({
    push: (value) => {
      if (isRecord(value)) {
        spans.push(value)
      }
    },
    flush() {},
    close() {}
  })
  await writeJsonlFile(transcript, [
    {
      timestamp: '2026-12-08T10:00:00.000Z',
      type: 'session_meta',
      payload: { id: SESSION_ID, cwd: '/repo/app' }
    },
    ...Array.from({ length: 20 }, (_, index) => record(index)).flat()
  ])
  initSessionParseCachePersistence({
    filePath: join(root, 'session-parse-cache.json'),
    appVersion: 'test'
  })
})

afterEach(async () => {
  setActiveSink(null)
  resetSessionParseCachePersistenceForTests()
  resetSessionParseCacheForTests()
  await rm(root, { recursive: true, force: true })
})

it('resumes a grown Codex rollout after a scanner restart instead of re-reading it (#60825)', async () => {
  await scan()
  const appended = lines([...record(20), ...record(21)])
  await appendFile(transcript, appended)
  await restartScanner()

  const resumed = await scan()
  expect(resumed.stats).toMatchObject({
    fullParses: 0,
    incremental: 1,
    bytesRead: Buffer.byteLength(appended)
  })

  // A cold cache parses the same bytes from zero; the resumed fold must match it exactly.
  const freshCache = await mkdtemp(join(tmpdir(), 'orca-resume-snapshot-fresh-'))
  try {
    await restartScanner(freshCache)
    const full = await scan()
    expect(full.stats).toMatchObject({ fullParses: 1 })
    expect(resumed.result.sessions).toEqual(full.result.sessions)
    expect(resumed.result.sessions[0]).toMatchObject({ messageCount: 22, totalTokens: 231 })
  } finally {
    await rm(freshCache, { recursive: true, force: true })
  }
})

it('re-reads a rollout whose leading bytes changed while the scanner was down', async () => {
  await scan()
  const original = await readFile(transcript, 'utf8')
  // Same length up to the old offset, so only the head fingerprint can tell.
  await writeFile(transcript, original.replace('/repo/app', '/repo/zzz') + lines(record(20)))
  await restartScanner()

  const { result, stats } = await scan()
  expect(stats).toMatchObject({ fullParses: 1, incremental: 0 })
  expect(result.sessions[0]?.cwd).toBe('/repo/zzz')
})

it('keeps resuming across successive restarts as the rollout keeps growing', async () => {
  await scan()
  for (const index of [20, 21, 22]) {
    await appendFile(transcript, lines(record(index)))
    await restartScanner()
    expect((await scan()).stats).toMatchObject({ fullParses: 0, incremental: 1 })
  }
})

it('re-reads a rollout that was truncated while the scanner was down', async () => {
  await scan()
  const original = await readFile(transcript, 'utf8')
  const kept = original.split('\n').slice(0, 7).join('\n')
  await writeFile(transcript, `${kept}\n`)
  await restartScanner()

  const { result, stats } = await scan()
  expect(stats).toMatchObject({ fullParses: 1, incremental: 0 })
  expect(result.sessions[0]?.messageCount).toBe(2)
})
