import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { writeCodexHistoryFixture } from '../native-chat/agent-session-journal/history-import/codex-history-test-fixture'
import type { TranscriptMessageSink } from '../ai-vault/transcripts/session-transcript-consumers'
import type { readCodexLocalHistory } from '../native-chat/transcript-history/codex/codex-local-history'
import { parseTraeSessionFile } from './trae-session-parser'

vi.mock('../native-chat/transcript-history/codex/codex-local-history', async (importOriginal) => {
  const actual = await importOriginal<{
    readCodexLocalHistory: typeof readCodexLocalHistory
  }>()
  let calls = 0
  return {
    ...actual,
    readCodexLocalHistory: vi.fn(
      async (
        input: Parameters<typeof readCodexLocalHistory>[0]
      ): ReturnType<typeof readCodexLocalHistory> => {
        calls += 1
        if (calls === 1) {
          return actual.readCodexLocalHistory(input)
        }
        let seen = 0
        return actual.readCodexLocalHistory({
          ...input,
          visitRecord: (descriptor) => {
            seen += 1
            if (seen > 5) {
              throw new Error('lineage changed during read')
            }
            input.visitRecord?.(descriptor)
          }
        })
      }
    )
  }
})

const PARENT = '01a17c7f-6f58-7a73-b87a-a8702ff2da18'
const CHILD = '01a17c7f-6f58-7a73-b87a-a8702ff2da17'
let account: string | undefined
const originalHome = process.env.TRAECLI_HOME
afterEach(async () => {
  if (account) {
    await rm(account, { recursive: true, force: true })
    account = undefined
  }
  if (originalHome === undefined) {
    delete process.env.TRAECLI_HOME
  } else {
    process.env.TRAECLI_HOME = originalHome
  }
})

it('resets messages published by a failed lineage read before falling back', async () => {
  account = await mkdtemp(join(tmpdir(), 'orca-trae-fallback-'))
  const store = join(account, 'sessions')
  await mkdir(store)
  process.env.TRAECLI_HOME = account
  const parent = await writeCodexHistoryFixture(store, PARENT, ['Earlier request'])
  const child = await writeCodexHistoryFixture(store, CHILD, ['Later request'], parent.position)
  const pushed: string[] = []
  const reset = vi.fn(() => {
    pushed.length = 0
  })
  const messages: TranscriptMessageSink = {
    active: true,
    push: (message) => pushed.push(message.text),
    reset
  }
  const session = await parseTraeSessionFile(
    {
      path: child.filePath,
      mtimeMs: 1_800_000_000_000,
      modifiedAt: '2027-01-15T08:00:00.000Z'
    },
    'linux',
    messages
  )
  expect(reset).toHaveBeenCalledTimes(1)
  expect(session?.sessionId).toBe(CHILD)
  expect(pushed).toEqual(['Later request', 'Later request answer'])
})
