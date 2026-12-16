import { createHash } from 'node:crypto'
import { appendFile, readFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createResumeHarness,
  jsonl,
  rolloutTurn,
  type ResumeHarness
} from '../scanner-fixtures/session-resume-point-fixtures'
import {
  registerTranscriptConsumer,
  resetTranscriptConsumersForTests,
  type TranscriptConsumer,
  type TranscriptReadOutcome
} from '../transcripts/session-transcript-consumers'
import { withSessionParseCacheDatabase } from './session-parse-cache-persistence'
import type * as FsAccess from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'

const slices = vi.hoisted((): { paths: string[] } => ({ paths: [] }))

vi.mock(
  '../../native-chat/transcript-filesystem/wsl-transcript-fs-access',
  async (importActual) => {
    const actual = await importActual<typeof FsAccess>()
    return {
      ...actual,
      readTranscriptSlice: (...args: Parameters<typeof actual.readTranscriptSlice>) => {
        slices.paths.push(args[0])
        return actual.readTranscriptSlice(...args)
      }
    }
  }
)

let harness: ResumeHarness | undefined

afterEach(async () => {
  resetTranscriptConsumersForTests()
  slices.paths.length = 0
  await harness?.dispose()
  harness = undefined
})

it('spends no reads on a resume point for an excluded worker transcript', async () => {
  harness = await createResumeHarness({ thread_source: 'subagent' })
  const { result } = await harness.scan()
  expect(result.sessions).toEqual([])
  expect(slices.paths).toEqual([])
})

type Cursor = { byteOffset: number; prefixHash: string | undefined }

/** Mirrors the search index: append only from its cursor, or prove the cursor on a replace read. */
function searchLikeConsumer() {
  const seen: { cursor: Cursor | null; indexed: string[]; modes: string[] } = {
    cursor: null,
    indexed: [],
    modes: []
  }
  const consumer: TranscriptConsumer = {
    resumableCursor: () =>
      seen.cursor?.prefixHash
        ? { byteOffset: seen.cursor.byteOffset, prefixHash: seen.cursor.prefixHash }
        : null,
    beginRead(start) {
      const cursor = seen.cursor
      if (start.mode === 'append' && cursor?.byteOffset !== start.previousByteOffset) {
        return null
      }
      const proving =
        start.mode === 'replace' && cursor && start.prefixOffsets?.has(cursor.byteOffset)
      let proven = !proving
      seen.modes.push(proving ? 'proved' : start.mode)
      const batch: string[] = []
      return {
        prefixReached(offset, digest) {
          if (proving && offset === cursor.byteOffset) {
            proven = digest === cursor.prefixHash
          }
        },
        message(message) {
          if (proven) {
            batch.push(message.text)
          }
        },
        finish(outcome: TranscriptReadOutcome) {
          seen.indexed.push(...batch)
          seen.cursor = { byteOffset: outcome.byteOffset, prefixHash: outcome.prefixHash }
        }
      }
    }
  }
  registerTranscriptConsumer(consumer)
  return seen
}

async function prefixDigest(path: string, byteOffset: number): Promise<string> {
  const bytes = await readFile(path)
  return createHash('sha256').update(bytes.subarray(0, byteOffset)).digest('hex')
}

it('keeps the search cursor provable across a restored append, so a missed restore indexes only the delta (#60825)', async () => {
  harness = await createResumeHarness()
  const search = searchLikeConsumer()
  await harness.scan()
  expect(search.indexed).toContain('question 0')

  await appendFile(harness.transcript, jsonl(rolloutTurn(20)))
  await harness.restart()
  expect((await harness.scan()).stats).toMatchObject({ fullParses: 0, incremental: 1 })
  const cursor = search.cursor
  expect(cursor?.prefixHash).toBe(await prefixDigest(harness.transcript, cursor?.byteOffset ?? 0))

  // Drop the saved fold: the next read is a whole replacement that must prove the cursor's prefix.
  await appendFile(harness.transcript, jsonl(rolloutTurn(21)))
  await harness.restart()
  withSessionParseCacheDatabase((db) => db.exec('DELETE FROM resume_points'), undefined)
  search.indexed.length = 0
  expect((await harness.scan()).stats).toMatchObject({ fullParses: 1 })
  expect(search.modes.at(-1)).toBe('proved')
  expect(search.indexed).toContain('question 21')
  expect(search.indexed).not.toContain('question 20')
  expect(search.indexed).not.toContain('question 0')
})
