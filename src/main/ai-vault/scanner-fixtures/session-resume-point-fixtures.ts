import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setActiveSink } from '../../observability/tracer'
import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { isolatedScanRoots, writeJsonlFile } from './session-scanner-test-fixtures'
import { scanAiVaultSessions } from '../session-scanner'
import {
  flushSessionParseCachePersist,
  initSessionParseCachePersistence,
  resetSessionParseCachePersistenceForTests
} from '../parse-cache/session-parse-cache-persistence'
import { resetSessionParseCacheForTests } from '../parse-cache/session-parse-cache-store'
import { setResumePointMinBytesForTests } from '../parse-cache/session-resume-points'

export const RESUME_SESSION_ID = '019f0000-1111-7222-8333-444444444444'
const BIG_OUTPUT = 'tool output '.repeat(20_000)

/** One user turn, a ~240 KB tool output and a token count: three lines per index. */
export function rolloutTurn(index: number): unknown[] {
  const minute = String(index % 60).padStart(2, '0')
  return [
    {
      timestamp: `2026-12-08T10:${minute}:00.000Z`,
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: `question ${index}` }
    },
    {
      timestamp: `2026-12-08T10:${minute}:01.000Z`,
      type: 'response_item',
      payload: { type: 'custom_tool_call_output', call_id: `call-${index}`, output: BIG_OUTPUT }
    },
    {
      timestamp: `2026-12-08T10:${minute}:02.000Z`,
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

export function jsonl(records: unknown[]): string {
  return records.map((value) => `${JSON.stringify(value)}\n`).join('')
}

export type ResumeHarness = {
  root: string
  transcript: string
  scan(): Promise<{
    result: Awaited<ReturnType<typeof scanAiVaultSessions>>
    stats: Record<string, unknown>
  }>
  /** A scanner child exits on idle and its successor starts with only what SQLite kept. */
  restart(cacheDir?: string): Promise<void>
  dispose(): Promise<void>
}

/** A ~4.8 MB rollout with the resume threshold lowered to 1 MB so every test file qualifies. */
export async function createResumeHarness(
  meta: Record<string, unknown> = {}
): Promise<ResumeHarness> {
  const root = await mkdtemp(join(tmpdir(), 'orca-resume-point-'))
  const roots = isolatedScanRoots(root)
  const transcript = join(
    roots.codexSessionsDir,
    '2026',
    '12',
    '08',
    `rollout-2026-12-08T10-00-00-${RESUME_SESSION_ID}.jsonl`
  )
  const spans: Record<string, unknown>[] = []
  setActiveSink({
    push: (value) => {
      if (isRecord(value)) {
        spans.push(value)
      }
    },
    flush() {},
    close() {}
  })
  setResumePointMinBytesForTests(1024 * 1024)
  await writeJsonlFile(transcript, [
    {
      timestamp: '2026-12-08T10:00:00.000Z',
      type: 'session_meta',
      payload: { id: RESUME_SESSION_ID, cwd: '/repo/app', ...meta }
    },
    ...Array.from({ length: 20 }, (_, index) => rolloutTurn(index)).flat()
  ])
  const init = (cacheDir: string) =>
    initSessionParseCachePersistence({
      filePath: join(cacheDir, 'session-parse-cache.json'),
      appVersion: 'test'
    })
  init(root)
  return {
    root,
    transcript,
    async scan() {
      spans.length = 0
      const result = await scanAiVaultSessions({ ...roots, unlimited: true })
      const scanSpan = spans.find((span) => span.name === 'aiVault.scan')
      return { result, stats: isRecord(scanSpan?.attributes) ? scanSpan.attributes : {} }
    },
    async restart(cacheDir = root) {
      await flushSessionParseCachePersist()
      resetSessionParseCachePersistenceForTests()
      resetSessionParseCacheForTests()
      init(cacheDir)
    },
    async dispose() {
      setActiveSink(null)
      setResumePointMinBytesForTests()
      resetSessionParseCachePersistenceForTests()
      resetSessionParseCacheForTests()
      await rm(root, { recursive: true, force: true })
    }
  }
}
