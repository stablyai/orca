import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, toNamespacedPath } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { writeCodexHistoryFixture } from '../agent-session-journal/history-import/codex-history-test-fixture'
import { prepareLegacyTranscriptImport } from '../agent-session-journal/history-import/journal-legacy-import'
import { prepareCodexAdoption } from './codex-adoption-preparation'
import { readCodexStateDbBackfillStatusOffMain } from '../../codex/history/index/codex-state-db-off-main'
import { readCodexStateThreadInfoFromWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'

vi.mock('../../codex/history/index/codex-state-db-off-main', () => ({
  readCodexStateDbBackfillStatusOffMain: vi.fn()
}))
vi.mock('../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', () => ({
  readCodexStateThreadInfoFromWorker: vi.fn()
}))

const thread = '019abcde-0000-0000-0000-000000000001'
const page = '019abcde-0000-0000-0000-000000000002'
let home: string
let store: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-adoption-'))
  store = join(home, 'sessions')
  await mkdir(store)
  vi.mocked(readCodexStateDbBackfillStatusOffMain).mockResolvedValue({
    kind: 'complete',
    stateDbPath: join(home, 'state_5.sqlite')
  })
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

function adopt(transcriptPath: string, rolloutPath: string) {
  vi.mocked(readCodexStateThreadInfoFromWorker).mockResolvedValue({
    ok: true,
    rolloutPath,
    children: []
  })
  return prepareCodexAdoption(
    { accountHome: { variable: 'CODEX_HOME', path: home }, transcriptPath },
    thread,
    undefined,
    []
  )
}

it('imports the indexed continuation even when History supplied a root path', async () => {
  const root = await writeCodexHistoryFixture(store, thread, ['first'])
  const head = await writeCodexHistoryFixture(store, page, ['latest'], root.position, thread)
  const content = await readFile(head.filePath, 'utf8')
  await writeFile(
    head.filePath,
    content.replace('"payload":{', `"payload":{"base_instructions":"${'x'.repeat(70000)}",`)
  )
  const selected = await adopt(root.filePath, toNamespacedPath(head.filePath))
  const result = await prepareLegacyTranscriptImport({
    agent: 'codex',
    sessionId: thread,
    options: {
      filePath: selected.transcriptPath,
      source: { providerSessionId: thread, workspaceCwd: '/workspace', conversationStore: store }
    }
  })
  expect(result.ok && result.items.map((item) => item.body)).toMatchObject([
    { blocks: [{ text: 'first' }] },
    { blocks: [{ text: 'first answer' }] },
    { blocks: [{ text: 'latest' }] },
    { blocks: [{ text: 'latest answer' }] }
  ])
})

it.each(['outside', 'mismatch'])('refuses an indexed path with %s identity', async (kind) => {
  const root = await writeCodexHistoryFixture(store, thread, ['first'])
  const head = await writeCodexHistoryFixture(
    kind === 'outside' ? home : store,
    page,
    ['other'],
    undefined,
    thread
  )
  if (kind === 'mismatch') {
    await writeFile(head.filePath, (await readFile(head.filePath, 'utf8')).replace(thread, page))
  }
  await expect(adopt(root.filePath, head.filePath)).rejects.toThrow(/account|identity/)
})
