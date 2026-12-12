import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { scanClaudeUsageFiles } from './scanner'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'

vi.mock('./transcript-file-discovery', () => ({ listClaudeTranscriptFiles: vi.fn() }))

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-claude-subagent-model-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const SESSION_ID = '3f2b6c1e-8a4d-4f0e-9b7a-2d5c8e1f4a60'

const row = (id: number, model: string, timestamp: string, isSidechain = false) =>
  `${JSON.stringify({
    type: 'assistant',
    sessionId: SESSION_ID,
    timestamp,
    cwd: directory,
    requestId: `request-${id}`,
    uuid: `uuid-${id}`,
    isSidechain,
    message: {
      id: `message-${id}`,
      model,
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0 }
    }
  })}\n`

it("keeps the main transcript's model when a subagent file of the same session merges last", async () => {
  const main = join(directory, `${SESSION_ID}.jsonl`)
  const subagent = join(directory, SESSION_ID, 'subagents', 'agent-a1b2c3.jsonl')
  await mkdir(join(directory, SESSION_ID, 'subagents'), { recursive: true })
  await writeFile(
    main,
    row(1, 'claude-opus-4-6', '2026-12-01T12:00:00.000Z') +
      row(2, 'claude-opus-4-6', '2026-12-01T12:10:00.000Z')
  )
  await writeFile(subagent, row(3, 'claude-haiku-4-5', '2026-12-01T12:05:00.000Z', true))
  // Discovery returns sorted paths, so the subagent file follows `<sessionId>.jsonl`.
  vi.mocked(listClaudeTranscriptFiles).mockResolvedValue([main, subagent])

  const { sessions } = await scanClaudeUsageFiles([])

  expect(sessions.map((session) => [session.sessionId, session.model])).toEqual([
    [SESSION_ID, 'claude-opus-4-6']
  ])
})
