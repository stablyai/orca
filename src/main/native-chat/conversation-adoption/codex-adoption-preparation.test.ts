import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, toNamespacedPath } from 'node:path'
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

function adopt(transcriptPath: string, rolloutPath: string, account = home, destination?: string) {
  vi.mocked(readCodexStateThreadInfoFromWorker).mockResolvedValue({
    ok: true,
    rolloutPath,
    children: []
  })
  return prepareCodexAdoption(
    { accountHome: { variable: 'CODEX_HOME', path: account }, transcriptPath },
    thread,
    destination
      ? async (args) => {
          await copyFile(args.filePath, join(destination, 'sessions', basename(args.filePath)))
          return { useRealCodexHome: false, substituteCodexHome: destination }
        }
      : undefined,
    destination ? [{ variable: 'CODEX_HOME', path: destination }] : []
  )
}

it('accepts the canonical indexed path for a linked account home', async () => {
  const alias = join(home, 'alias')
  await symlink(home, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const root = await writeCodexHistoryFixture(store, thread, ['first'])
  const head = await writeCodexHistoryFixture(store, page, ['last'], root.position, thread)
  const canonical = await realpath(head.filePath)
  const selected = await adopt(join(alias, 'sessions', basename(root.filePath)), canonical, alias)
  expect(selected.transcriptPath).toBe(canonical)
})

it('imports the full lineage when preparation copies only the continuation to another home', async () => {
  const destination = join(home, 'target')
  await mkdir(join(destination, 'sessions'), { recursive: true })
  const root = await writeCodexHistoryFixture(store, thread, ['first'])
  const head = await writeCodexHistoryFixture(store, page, ['last'], root.position, thread)
  const prepared = await adopt(root.filePath, head.filePath, home, destination)
  expect(prepared.accountHome).toEqual({ variable: 'CODEX_HOME', path: destination })
  const source = prepared.importSource ?? prepared
  if ('kind' in source.accountHome) {
    throw new Error('Expected a Codex account')
  }
  const result = await prepareLegacyTranscriptImport({
    agent: 'codex',
    sessionId: thread,
    options: {
      filePath: source.transcriptPath,
      source: {
        providerSessionId: thread,
        workspaceCwd: '/workspace',
        conversationStore: join(source.accountHome.path, 'sessions')
      }
    }
  })
  expect(result.ok && result.items.map((item) => item.body)).toMatchObject([
    { blocks: [{ text: 'first' }] },
    { blocks: [{ text: 'first answer' }] },
    { blocks: [{ text: 'last' }] },
    { blocks: [{ text: 'last answer' }] }
  ])
})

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
